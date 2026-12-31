//! Combine sets applies each combination as one `set_active` of the union of the ticked sets.
//! These check what that does on disk: a mod two sets share is never unlinked while one of them
//! is still ticked, and nothing else in either folder changes.

use super::*;

const MODS: [&str; 6] = [
    "FS25_GPS",
    "FS25_AutoDrive",
    "FS25_Peterbilt",
    "FS25_Flatbed",
    "FS25_GaugeMap",
    "FS25_PanhandleMap",
];
const BASE: &[&str] = &["FS25_GPS", "FS25_AutoDrive"];
const TRUCKS: &[&str] = &["FS25_Peterbilt", "FS25_Flatbed"];
const GAUGE: &[&str] = &["FS25_GaugeMap", "FS25_AutoDrive", "FS25_Peterbilt"];
const PANHANDLE: &[&str] = &["FS25_PanhandleMap", "FS25_GPS"];

struct Fixture {
    base: PathBuf,
    conn: Connection,
    layout: Layout,
}

/// Every mod parked in the archive, plus a loose file in the mods folder that isn't Silo's.
fn fixture(tag: &str) -> Fixture {
    let base = temp_dir_for(tag);
    let mods = base.join("mods");
    let layout = Layout::default_for(&mods);
    std::fs::create_dir_all(layout.archive.join("Vehicles")).unwrap();
    let conn = db::open(&base.join("silo.db")).unwrap();
    for tech in MODS {
        let zip = layout.archive.join("Vehicles").join(format!("{tech}.zip"));
        std::fs::write(zip, format!("PK\x03\x04 {tech}")).unwrap();
        organize_row(&conn, &mods, tech, "Vehicles", false);
    }
    std::fs::write(mods.join("notes.txt"), b"mine").unwrap();
    Fixture { base, conn, layout }
}

impl Fixture {
    fn flat(&self, tech: &str) -> PathBuf {
        self.layout.mods.join(format!("{tech}.zip"))
    }
    fn archived(&self, tech: &str) -> PathBuf {
        self.layout
            .archive
            .join("Vehicles")
            .join(format!("{tech}.zip"))
    }
    fn apply(&self, sets: &[&[&str]]) -> Report {
        let wanted: HashSet<String> = sets
            .iter()
            .flat_map(|s| s.iter().map(|t| t.to_string()))
            .collect();
        set_active(&self.conn, &self.layout, &wanted)
    }
    fn on(&self) -> Vec<&'static str> {
        MODS.into_iter().filter(|t| self.flat(t).exists()).collect()
    }
    /// Every archived file's bytes, and the file that isn't Silo's.
    fn untouchables(&self) -> Vec<Vec<u8>> {
        MODS.into_iter()
            .map(|t| std::fs::read(self.archived(t)).unwrap())
            .chain([std::fs::read(self.layout.mods.join("notes.txt")).unwrap()])
            .collect()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.base);
    }
}

/// An open handle that lets others read and write but not delete or rename: unlinking the file
/// fails while it lives.
#[cfg(windows)]
fn pin(path: &Path) -> std::fs::File {
    use std::os::windows::fs::OpenOptionsExt;
    std::fs::OpenOptions::new()
        .read(true)
        .share_mode(1 | 2)
        .open(path)
        .unwrap()
}

/// (file id, number of names) of a file.
#[cfg(windows)]
fn identity(path: &Path) -> (u64, u32) {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };
    let file = std::fs::File::open(path).unwrap();
    // SAFETY: the handle is open for the call and `info` is a plain struct it fills.
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    let ok = unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) };
    assert_ne!(ok, 0);
    let id = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    (id, info.nNumberOfLinks)
}

#[cfg(unix)]
fn identity(path: &Path) -> (u64, u32) {
    use std::os::unix::fs::MetadataExt;
    let m = std::fs::metadata(path).unwrap();
    (m.ino(), m.nlink() as u32)
}

#[test]
fn combined_sets_share_one_link_and_leave_everything_else_alone() {
    let f = fixture("combine_sequence");
    let before = f.untouchables();

    assert!(f.apply(&[BASE, TRUCKS, GAUGE]).errors.is_empty());
    assert_eq!(
        f.on(),
        [
            "FS25_GPS",
            "FS25_AutoDrive",
            "FS25_Peterbilt",
            "FS25_Flatbed",
            "FS25_GaugeMap"
        ]
    );
    let shared = identity(&f.flat("FS25_Peterbilt"));
    assert_eq!(shared, identity(&f.archived("FS25_Peterbilt")));
    assert_eq!(
        shared.1, 2,
        "one link in the archive, one in the mods folder"
    );

    // Dropping Trucks: Gauge still holds Peterbilt, so it is never unlinked, not even briefly.
    let rep = {
        #[cfg(windows)]
        let _held = pin(&f.flat("FS25_Peterbilt"));
        f.apply(&[BASE, GAUGE])
    };
    assert!(rep.errors.is_empty(), "{:?}", rep.errors);
    assert_eq!(rep.changed, 1, "only Flatbed moved");
    assert_eq!(identity(&f.flat("FS25_Peterbilt")), shared);

    assert!(f.apply(&[BASE, PANHANDLE]).errors.is_empty());
    assert_eq!(f.on(), ["FS25_GPS", "FS25_AutoDrive", "FS25_PanhandleMap"]);
    assert_eq!(identity(&f.archived("FS25_Peterbilt")).1, 1);

    assert!(f.apply(&[BASE, TRUCKS, PANHANDLE]).errors.is_empty());
    assert_eq!(f.on().len(), 5);

    // Undo to nothing active.
    assert!(f.apply(&[]).errors.is_empty());
    assert!(f.on().is_empty());
    assert_eq!(f.untouchables(), before);
}

#[test]
fn a_copied_projection_of_a_shared_mod_is_left_as_it_is() {
    let f = fixture("combine_copies");
    // What a cloud-synced or cross-drive mods folder holds: copies, not links.
    for tech in ["FS25_Peterbilt", "FS25_Flatbed"] {
        std::fs::copy(f.archived(tech), f.flat(tech)).unwrap();
    }
    let before = f.untouchables();
    let kept = identity(&f.flat("FS25_Peterbilt"));
    assert_eq!(kept.1, 1);

    let rep = f.apply(&[GAUGE]);

    assert!(rep.errors.is_empty(), "{:?}", rep.errors);
    assert_eq!(identity(&f.flat("FS25_Peterbilt")), kept);
    assert!(!f.flat("FS25_Flatbed").exists());
    assert_eq!(f.untouchables(), before);
}

#[cfg(windows)]
#[test]
fn a_locked_mod_is_reported_and_stays_and_a_second_try_finishes() {
    let f = fixture("combine_locked");
    assert!(f.apply(&[TRUCKS]).errors.is_empty());
    let before = f.untouchables();

    let held = pin(&f.flat("FS25_Flatbed"));
    let rep = f.apply(&[BASE]);
    assert_eq!(rep.errors.len(), 1, "{:?}", rep.errors);
    assert!(rep.errors[0].starts_with("FS25_Flatbed"));
    assert_eq!(f.on(), ["FS25_GPS", "FS25_AutoDrive", "FS25_Flatbed"]);
    assert_eq!(f.untouchables(), before);

    drop(held);
    assert!(f.apply(&[BASE]).errors.is_empty());
    assert_eq!(f.on(), ["FS25_GPS", "FS25_AutoDrive"]);
}
