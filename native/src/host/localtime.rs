/// Local time for `Date`: the host time zone's offsets, and the local-time getters, setters and
/// constructor computed from them as V8 does, embedded in generated code that uses them (see
/// docs/language/dates.md).
///
/// The time zone is read once, when first needed, as Node.js reads it. On Windows Node.js hands a
/// non-empty `TZ` to ICU: an IANA name (matched exactly), one of ICU's three-letter aliases such
/// as `PST`, or a custom `GMT+hh:mm` zone, and anything else is ICU's `Etc/Unknown`, which is
/// UTC; without `TZ` it is the Windows time zone mapped to its IANA zone for the user's region,
/// as ICU detects it (CLDR's table, in `__tsr_host_windows_zones`). On Unix ICU's host
/// detection reads `TZ` itself, checking short names against the C library (see `host`).
/// Offsets come from the `jiff` crate with its bundled copy of the IANA time zone database,
/// pinned to the release Node.js 24 bundles (2025c). A UTC time converts to local time with the
/// zone's offset at that instant; a local time converts back with the offset in effect before a
/// transition, as V8 asks ICU for (a skipped local time moves forward, a repeated one is the
/// first of the two).
pub mod __tsr_host_localtime {
    #![allow(dead_code)]

    use super::__tsr_date::{
        MONTHS, WEEKDAYS, days_from_civil, format_year, integer, make_date, make_day, make_time,
        time_clip, time_within_day, year_month_day,
    };
    #[cfg(windows)]
    use super::__tsr_host_windows_zones::ZONES;
    use super::__tsr_host_zone_ids::IDS;
    use ::std::string::String;
    use ::std::sync::OnceLock;
    use ::std::vec::Vec;

    const MS_PER_DAY: i64 = 86_400_000;
    /// Gregorian dates repeat every 400 years (146,097 days, a whole number of weeks), and so
    /// do a time zone's rules after its last transition.
    const CYCLE: i64 = 146_097 * MS_PER_DAY;
    /// V8's kMaxTimeBeforeUTCInMs: local times beyond it are NaN.
    const MAX_LOCAL: f64 = 8.64e15 + 864_000_000.0;

    enum Zone {
        /// A fixed offset in milliseconds (a custom `GMT+hh:mm` zone, or UTC).
        Fixed(i64),
        Named(::jiff::tz::TimeZone),
    }

    /// ICU's aliases that are not IANA names (Java's three-letter time zone IDs).
    const ALIASES: &[(&str, &str)] = &[
        ("ACT", "Australia/Darwin"),
        ("AET", "Australia/Sydney"),
        ("AGT", "America/Buenos_Aires"),
        ("ART", "Africa/Cairo"),
        ("AST", "America/Anchorage"),
        ("BET", "America/Sao_Paulo"),
        ("BST", "Asia/Dhaka"),
        ("CAT", "Africa/Maputo"),
        ("CNT", "America/St_Johns"),
        ("CST", "America/Chicago"),
        ("CTT", "Asia/Shanghai"),
        ("EAT", "Africa/Nairobi"),
        ("ECT", "Europe/Paris"),
        ("IET", "America/Indianapolis"),
        ("IST", "Asia/Calcutta"),
        ("JST", "Asia/Tokyo"),
        ("MIT", "Pacific/Apia"),
        ("NET", "Asia/Yerevan"),
        ("NST", "Pacific/Auckland"),
        ("PLT", "Asia/Karachi"),
        ("PNT", "America/Phoenix"),
        ("PRT", "America/Puerto_Rico"),
        ("PST", "America/Los_Angeles"),
        ("SST", "Pacific/Guadalcanal"),
        ("VST", "Asia/Saigon"),
    ];

    /// A custom ICU zone `GMT[+-]h[h][[:]mm[[:]ss]]` ("GMT" in any case): its offset in ms.
    fn custom(id: &str) -> Option<i64> {
        let head = id.get(..3)?;
        if !head.eq_ignore_ascii_case("GMT") {
            return None;
        }
        let rest = &id[3..];
        let sign = match rest.as_bytes().first()? {
            b'+' => 1,
            b'-' => -1,
            _ => return None,
        };
        let rest = &rest[1..];
        if rest.is_empty()
            || !rest
                .bytes()
                .all(|byte| byte.is_ascii_digit() || byte == b':')
        {
            return None;
        }
        let number = |text: &str| text.parse::<i64>().ok();
        let (hours, minutes, seconds) = if rest.contains(':') {
            let parts: Vec<&str> = rest.split(':').collect();
            if parts.len() > 3
                || parts[0].is_empty()
                || parts[0].len() > 2
                || parts[1..].iter().any(|part| part.len() != 2)
            {
                return None;
            }
            (
                number(parts[0])?,
                number(parts[1])?,
                parts.get(2).map_or(Some(0), |part| number(part))?,
            )
        } else {
            let value = number(rest)?;
            match rest.len() {
                1 | 2 => (value, 0, 0),
                3 | 4 => (value / 100, value % 100, 0),
                5 | 6 => (value / 10_000, value / 100 % 100, value % 100),
                _ => return None,
            }
        };
        if hours > 23 || minutes > 59 || seconds > 59 {
            return None;
        }
        Some(sign * ((hours * 60 + minutes) * 60 + seconds) * 1000)
    }

    /// Names ICU knows that are links the time zone database has dropped.
    const RETIRED: &[(&str, &str)] = &[
        ("Canada/East-Saskatchewan", "America/Regina"),
        ("US/Pacific-New", "America/Los_Angeles"),
    ];

    /// The ICU zone with this ID, as `TimeZone::createSystemTimeZone` finds it: an IANA name or
    /// link, matched exactly, or one of ICU's aliases.
    fn system_zone(id: &str) -> Option<::jiff::tz::TimeZone> {
        if id.starts_with("SystemV/") {
            ::std::panic!(
                "the time zone {id:?} is not supported by compiled code (ICU's SystemV zones)"
            );
        }
        let name = linked(id);
        match ::jiff::tz::TimeZone::get(name) {
            // ICU matches names exactly, the database ignoring case.
            Ok(zone) if zone.iana_name() == Some(name) && name != "Factory" => Some(zone),
            _ => None,
        }
    }

    /// The database name of an ICU alias or retired link.
    fn linked(id: &str) -> &str {
        ALIASES
            .iter()
            .chain(RETIRED)
            .find(|(alias, _)| *alias == id)
            .map_or(id, |(_, name)| name)
    }

    /// The zone of an ID given to ICU's `TimeZone::createTimeZone`: a system zone or a custom
    /// `GMT` zone, and otherwise `Etc/Unknown`, which is UTC.
    fn named(id: &str) -> Zone {
        // GMT+0 and GMT-0 are IANA links with a different display name from custom zones.
        if let Some(zone) = system_zone(id) {
            return Zone::Named(zone);
        }
        Zone::Fixed(custom(id).unwrap_or(0))
    }

    /// The ID V8 reports for the zone `id` names: ICU's canonical ID of a system zone, the
    /// offset of a custom zone, and `Etc/Unknown`.
    fn reported(id: &str) -> String {
        // ICU's `GMT` zone is reported as an offset, unlike the links to it.
        if id == "GMT" {
            return String::from("+00:00");
        }
        if system_zone(id).is_some() {
            let name = linked(id);
            return String::from(
                IDS.binary_search_by_key(&name, |&(from, _)| from)
                    .map_or(name, |index| IDS[index].1),
            );
        }
        let Some(offset) = custom(id) else {
            return String::from("Etc/Unknown");
        };
        let seconds = offset.abs() / 1000;
        let mut text = ::std::format!(
            "{}{:02}:{:02}",
            if offset < 0 { '-' } else { '+' },
            seconds / 3600,
            seconds / 60 % 60
        );
        if seconds % 60 != 0 {
            text.push_str(&::std::format!(":{:02}", seconds % 60));
        }
        text
    }

    /// The zones `Intl.DateTimeFormat` has been given at run time, by the name given.
    static REQUESTED: ::std::sync::Mutex<Vec<(String, Zone)>> = ::std::sync::Mutex::new(Vec::new());

    /// A `timeZone` option: -1 for one `Intl.DateTimeFormat` rejects (a `RangeError`),
    /// otherwise the number `in_intl_zone` takes. Names match ignoring ASCII case, unlike `TZ`.
    pub fn intl_zone(name: &[u16]) -> f64 {
        let Ok(name) = String::from_utf16(name) else {
            return -1.0;
        };
        let mut requested = REQUESTED.lock().unwrap_or_else(|error| error.into_inner());
        if let Some(index) = requested.iter().position(|entry| entry.0 == name) {
            return index as f64;
        }
        let Some(zone) = offset_zone(&name).or_else(|| named_zone(&name)) else {
            return -1.0;
        };
        requested.push((name, zone));
        (requested.len() - 1) as f64
    }

    /// `+hh`, `+hhmm` or `+hh:mm`, the sign also U+2212.
    fn offset_zone(name: &str) -> Option<Zone> {
        let (sign, rest) = match name.strip_prefix('+') {
            Some(rest) => (1, rest),
            None => (-1, name.strip_prefix(['-', '\u{2212}'])?),
        };
        let (hours, minutes) = match rest.len() {
            2 => (rest, "00"),
            4 => rest.split_at_checked(2)?,
            5 => (rest.get(..2)?, rest.get(2..)?.strip_prefix(':')?),
            _ => return None,
        };
        let number = |text: &str, most: i64| {
            (text.len() == 2 && text.bytes().all(|b| b.is_ascii_digit()))
                .then(|| text.parse::<i64>().ok())
                .flatten()
                .filter(|&value| value <= most)
        };
        let minutes = number(hours, 23)? * 60 + number(minutes, 59)?;
        Some(Zone::Fixed(sign * minutes * 60_000))
    }

    fn named_zone(name: &str) -> Option<Zone> {
        if name.to_ascii_lowercase().starts_with("systemv/") {
            ::std::panic!(
                "the time zone {name:?} is not supported by compiled code (ICU's SystemV zones)"
            );
        }
        let name = ALIASES
            .iter()
            .chain(RETIRED)
            .find(|(alias, _)| alias.eq_ignore_ascii_case(name))
            .map_or(name, |(_, name)| name);
        if name.eq_ignore_ascii_case("Factory") || name.eq_ignore_ascii_case("Etc/Unknown") {
            return None;
        }
        let zone = ::jiff::tz::TimeZone::get(name).ok()?;
        zone.iana_name()
            .is_some_and(|found| found.eq_ignore_ascii_case(name))
            .then_some(Zone::Named(zone))
    }

    /// The local time in the zone `intl_zone` numbered.
    pub fn in_intl_zone(time: f64, zone: f64) -> f64 {
        if !time.is_finite() {
            return f64::NAN;
        }
        if zone < 0.0 {
            return local(time);
        }
        let requested = REQUESTED.lock().unwrap_or_else(|error| error.into_inner());
        match &requested[zone as usize].1 {
            Zone::Fixed(offset) => time + *offset as f64,
            Zone::Named(zone) => time + named_offset(zone, time as i64) as f64,
        }
    }

    /// The host's zone, and the ID `Intl.DateTimeFormat().resolvedOptions().timeZone` gives for
    /// it (empty where that is not known).
    fn detected() -> &'static (Zone, String) {
        static ZONE: OnceLock<(Zone, String)> = OnceLock::new();
        ZONE.get_or_init(host)
    }

    fn zone() -> &'static Zone {
        &detected().0
    }

    /// `Intl.DateTimeFormat().resolvedOptions().timeZone`.
    pub fn time_zone_id() -> Vec<u16> {
        let id = &detected().1;
        if id.is_empty() {
            ::std::panic!("the ID of this host time zone is not known to compiled code; set TZ");
        }
        id.encode_utf16().collect()
    }

    /// Node.js on Windows sets ICU's default zone from a non-empty `TZ` when it starts
    /// (`node.cc`); without one, ICU maps the Windows time zone.
    #[cfg(not(unix))]
    fn host() -> (Zone, String) {
        match ::std::env::var_os("TZ") {
            Some(id) if id.is_empty() => ::std::panic!(
                "an empty TZ environment variable is not supported by compiled code; unset it"
            ),
            Some(id) => {
                let id = String::from_utf8_lossy(id.as_encoded_bytes());
                (named(&id), reported(&id))
            }
            None => system_default(),
        }
    }

    #[cfg(not(any(unix, windows)))]
    fn system_default() -> (Zone, String) {
        match ::jiff::tz::TimeZone::try_system() {
            Ok(zone) => {
                let id = zone.iana_name().map(reported).unwrap_or_default();
                (Zone::Named(zone), id)
            }
            Err(error) => ::std::panic!("cannot read the system time zone: {error}"),
        }
    }

    /// ICU's `uprv_detectWindowsTimeZone`: the Windows time zone's IANA zone for the user's
    /// region, or, where automatic daylight saving adjustment is turned off, the fixed zone of
    /// its standard offset. The registry holds what `GetDynamicTimeZoneInformation` and
    /// `GetUserGeoID` report.
    #[cfg(windows)]
    fn system_default() -> (Zone, String) {
        use ::windows_registry::{CURRENT_USER, LOCAL_MACHINE};
        let settings = LOCAL_MACHINE
            .open(r"SYSTEM\CurrentControlSet\Control\TimeZoneInformation")
            .expect("cannot read the Windows time zone");
        let text = |key: &::windows_registry::Key, value: &str| {
            key.get_string(value)
                .map(|text| String::from(text.trim_end_matches('\0')))
                .unwrap_or_default()
        };
        let name = text(&settings, "TimeZoneKeyName");
        let zero = |value: &str| {
            settings
                .get_value(value)
                .map_or(true, |data| data.iter().all(|&byte| byte == 0))
        };
        if settings
            .get_u32("DynamicDaylightTimeDisabled")
            .is_ok_and(|disabled| disabled != 0)
            && !name.is_empty()
            && zero("StandardStart")
            && zero("DaylightStart")
        {
            // Minutes west of UTC, as the sign of an `Etc/GMT` name.
            let bias = settings.get_u32("Bias").unwrap_or(0) as i32;
            if bias % 60 == 0 {
                let id = match bias {
                    0 => String::from("Etc/UTC"),
                    _ => ::std::format!("Etc/GMT{:+}", bias / 60),
                };
                return (named(&id), reported(&id));
            }
        }
        let region = CURRENT_USER
            .open(r"Control Panel\International\Geo")
            .map(|key| text(&key, "Name"))
            .unwrap_or_default();
        let found = |region: &str| {
            ZONES
                .binary_search_by(|&(windows, at, _)| (windows, at).cmp(&(name.as_str(), region)))
                .ok()
                .map(|index| ZONES[index].2)
        };
        match found(&region).or_else(|| found("001")) {
            Some(zone) => (named(zone), reported(zone)),
            None => ::std::panic!("the Windows time zone {name:?} has no IANA zone"),
        }
    }

    /// On Unix, Node.js leaves `TZ` to ICU's host detection (`TimeZone::detectHostTimeZone`):
    /// the ID is `TZ` if it may be an Olson ID, else the name `/etc/localtime` links to. ICU
    /// takes the system zone with that ID, unless the ID has 3 or 4 characters and the zone's
    /// standard offset is not the C library's (`timezone` after `tzset`), as for `TZ=PST`,
    /// which the C library reads as UTC. Without a zone it is a fixed zone at the C library's
    /// standard offset.
    #[cfg(unix)]
    fn host() -> (Zone, String) {
        use ::std::os::unix::ffi::OsStrExt;
        let tz = ::std::env::var_os("TZ");
        let tz = tz.as_ref().map(|tz| tz.as_bytes());
        let id = match tz {
            Some(tz) if olson_like(tz) => skip_zone_prefix(tz.strip_prefix(b":").unwrap_or(tz)),
            _ => match localtime_link() {
                Link::Named(id) => id,
                // glibc reads a missing /etc/localtime as UTC, its name ICU's ID.
                Link::Missing if tz.is_none() => b"UTC".to_vec(),
                _ => ::std::panic!(
                    "the time zone for {} depends on how ICU searches the time zone files, which \
                     compiled code does not follow: set TZ to an IANA name, or link \
                     /etc/localtime to a file in a zoneinfo directory",
                    tz.map_or(String::from("an unset TZ"), |tz| ::std::format!(
                        "TZ={:?}",
                        String::from_utf8_lossy(tz)
                    ))
                ),
            },
        };
        if id.is_empty() {
            // ICU's Etc/Unknown.
            return (Zone::Fixed(0), String::from("Etc/Unknown"));
        }
        let zone = ::std::str::from_utf8(&id).ok().and_then(system_zone);
        let name = ::std::str::from_utf8(&id).ok().map(reported).unwrap_or_default();
        match zone {
            Some(zone) if !(3..=4).contains(&id.len()) => (Zone::Named(zone), name),
            Some(zone) => {
                let raw = libc_standard_offset(tz);
                if raw == icu_raw_offset(&id, &zone) {
                    (Zone::Named(zone), name)
                } else {
                    (Zone::Fixed(raw), String::new())
                }
            }
            None => (Zone::Fixed(libc_standard_offset(tz)), String::new()),
        }
    }

    /// ICU's `isValidOlsonID`: no digit or comma, but for up to two digits at the end, or one
    /// of four POSIX-style names that are also IANA names.
    #[cfg(unix)]
    fn olson_like(id: &[u8]) -> bool {
        let mut index = id
            .iter()
            .take_while(|byte| !byte.is_ascii_digit() && **byte != b',')
            .count();
        index += id[index..]
            .iter()
            .take(2)
            .take_while(|byte| byte.is_ascii_digit())
            .count();
        index == id.len() || matches!(id, b"PST8PDT" | b"MST7MDT" | b"CST6CDT" | b"EST5EDT")
    }

    /// ICU's `skipZoneIDPrefix`: zoneinfo's `posix/` and `right/` copies name the same zones.
    #[cfg(unix)]
    fn skip_zone_prefix(id: &[u8]) -> Vec<u8> {
        id.strip_prefix(b"posix/")
            .or_else(|| id.strip_prefix(b"right/"))
            .unwrap_or(id)
            .to_vec()
    }

    #[cfg(unix)]
    enum Link {
        Named(Vec<u8>),
        Missing,
        Other,
    }

    /// The ID ICU reads from where `/etc/localtime` links: the path after `/zoneinfo/` in its
    /// real path, or in the link itself when the real path has none or is `posixrules`.
    #[cfg(unix)]
    fn localtime_link() -> Link {
        use ::std::os::unix::ffi::OsStrExt;
        const TZDEFAULT: &str = "/etc/localtime";
        let real = match ::std::fs::canonicalize(TZDEFAULT) {
            Ok(real) => real.as_os_str().as_bytes().to_vec(),
            Err(error) if error.kind() == ::std::io::ErrorKind::NotFound => return Link::Missing,
            Err(_) => return Link::Other,
        };
        if real == TZDEFAULT.as_bytes() {
            return Link::Other;
        }
        let tail = |path: &[u8]| {
            path.windows(10)
                .position(|window| window == b"/zoneinfo/")
                .map(|at| path[at + 10..].to_vec())
        };
        let mut found = tail(&real);
        if found.as_deref().is_none_or(|id| id == b"posixrules")
            && let Ok(link) = ::std::fs::read_link(TZDEFAULT)
        {
            let link = link.as_os_str().as_bytes();
            if !link.is_empty() {
                found = tail(link);
            }
        }
        match found.map(|id| skip_zone_prefix(&id)) {
            Some(id) if olson_like(&id) => Link::Named(id),
            _ => Link::Other,
        }
    }

    /// A zone's standard offset (ms) now, ICU's `getRawOffset`.
    #[cfg(unix)]
    fn icu_raw_offset(id: &[u8], zone: &::jiff::tz::TimeZone) -> i64 {
        // ICU's data is the IANA data's rearguard form, where Ireland's winter time is standard.
        if id == b"Eire" {
            return 0;
        }
        let now = ::jiff::Timestamp::now();
        let info = zone.to_offset_info(now);
        let offset = if info.dst().is_dst() {
            let Some(transition) = zone
                .following(now)
                .find(|transition| !transition.dst().is_dst())
            else {
                ::std::panic!("the time zone has no standard time")
            };
            transition.offset()
        } else {
            info.offset()
        };
        i64::from(offset.seconds()) * 1000
    }

    /// The standard offset (ms) glibc's `tzset` reads from `TZ` (`-timezone`): the zone file the
    /// value names, else a POSIX TZ string's standard offset, else UTC.
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    fn libc_standard_offset(tz: Option<&[u8]>) -> i64 {
        let tz: &[u8] = match tz {
            None => b"/etc/localtime",
            Some(b"") => b"Universal",
            Some(tz) => tz,
        };
        let tz = tz.strip_prefix(b":").unwrap_or(tz);
        if let Some(offset) = tzfile_standard_offset(tz) {
            return offset;
        }
        if tz.is_empty() || tz == b"/etc/localtime" {
            return 0;
        }
        posix_standard_offset(tz)
    }

    #[cfg(all(unix, not(all(target_os = "linux", target_env = "gnu"))))]
    fn libc_standard_offset(tz: Option<&[u8]>) -> i64 {
        ::std::panic!(
            "the time zone for TZ={:?} depends on the C library's reading of it, which compiled \
             code follows only for glibc on Linux; set TZ to an IANA name",
            tz.map(String::from_utf8_lossy)
        )
    }

    /// The standard offset (ms) glibc reads from a zone file: the offset of the last transition
    /// to standard time, or of the only type.
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    fn tzfile_standard_offset(tz: &[u8]) -> Option<i64> {
        use ::std::os::unix::ffi::{OsStrExt, OsStringExt};
        if tz.is_empty() {
            return None;
        }
        let mut path = Vec::new();
        if tz[0] != b'/' {
            match ::std::env::var_os("TZDIR").filter(|dir| !dir.is_empty()) {
                Some(dir) => path.extend(dir.into_vec()),
                None => path.extend_from_slice(b"/usr/share/zoneinfo"),
            }
            path.push(b'/');
        }
        path.extend_from_slice(tz);
        let data = ::std::fs::read(::std::ffi::OsStr::from_bytes(&path)).ok()?;
        let count = |at: usize| -> Option<usize> {
            let bytes: [u8; 4] = data.get(at..at + 4)?.try_into().ok()?;
            Some(u32::from_be_bytes(bytes) as usize)
        };
        let counts = |at: usize| -> Option<[usize; 6]> {
            if data.get(at..at + 4)? != b"TZif" {
                return None;
            }
            Some([
                count(at + 20)?,
                count(at + 24)?,
                count(at + 28)?,
                count(at + 32)?,
                count(at + 36)?,
                count(at + 40)?,
            ])
        };
        let [utc, std, leap, times, types, chars] = counts(0)?;
        // glibc reads the 64-bit data that follows the 32-bit data in version 2 and later.
        let (start, width) = if *data.get(4)? == 0 {
            (0, 4)
        } else {
            (44 + times * 5 + types * 6 + chars + leap * 8 + std + utc, 8)
        };
        let [utc, std, leap, times, types, chars] = counts(start)?;
        let indexes = start + 44 + times * width;
        let infos = indexes + times;
        let info = |index: usize| -> Option<(i64, bool)> {
            if index >= types {
                return None;
            }
            let at = infos + index * 6;
            let bytes: [u8; 4] = data.get(at..at + 4)?.try_into().ok()?;
            let dst = *data.get(at + 4)?;
            (dst <= 1).then_some((i64::from(i32::from_be_bytes(bytes)), dst == 1))
        };
        let offset = if times == 0 {
            info(0)?.0
        } else {
            let mut offset = 0;
            for index in (0..times).rev() {
                let (utc_offset, dst) = info(usize::from(*data.get(indexes + index)?))?;
                if !dst {
                    offset = utc_offset;
                    break;
                }
            }
            offset
        };
        // Once glibc computes a local time past the last transition it takes the standard offset
        // from the file's TZ string instead, so the two must agree.
        if width == 8 {
            let footer = infos + types * 6 + chars + leap * 12 + std + utc;
            let footer = data.get(footer + 1..)?;
            let footer = &footer[..footer.iter().position(|byte| *byte == b'\n')?];
            if !footer.is_empty() && posix_standard_offset(footer) != offset * 1000 {
                ::std::panic!(
                    "the time zone file for TZ={:?} has two standard offsets, which compiled \
                     code does not choose between; set TZ to an IANA name",
                    String::from_utf8_lossy(tz)
                );
            }
        }
        Some(offset * 1000)
    }

    /// The standard offset (ms) of a POSIX TZ string as glibc parses it: a name of three or more
    /// letters (or `<...>`), then `[+-]hh[:mm[:ss]]` west of UTC; without one, UTC.
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    fn posix_standard_offset(tz: &[u8]) -> i64 {
        let mut at = tz
            .iter()
            .take_while(|byte| byte.is_ascii_alphabetic())
            .count();
        if at < 3 {
            if tz.first() != Some(&b'<') {
                return 0;
            }
            let length = tz[1..]
                .iter()
                .take_while(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'-'))
                .count();
            if tz.get(length + 1) != Some(&b'>') || length < 3 {
                return 0;
            }
            at = length + 2;
        }
        let mut rest = &tz[at..];
        let sign = match rest.first() {
            Some(b'-') => 1,
            Some(b'+') => -1,
            Some(byte) if byte.is_ascii_digit() => -1,
            _ => return 0,
        };
        if matches!(rest[0], b'+' | b'-') {
            rest = &rest[1..];
        }
        // sscanf("%hu%n:%hu%n:%hu%n")
        let Some(hours) = scan_unsigned_short(&mut rest) else {
            return 0;
        };
        let mut minutes = 0;
        let mut seconds = 0;
        if let Some(mut after) = rest.strip_prefix(b":")
            && let Some(value) = scan_unsigned_short(&mut after)
        {
            minutes = value;
            if let Some(mut after) = after.strip_prefix(b":")
                && let Some(value) = scan_unsigned_short(&mut after)
            {
                seconds = value;
            }
        }
        sign * (seconds.min(59) + minutes.min(59) * 60 + hours.min(24) * 3600) * 1000
    }

    /// C's `%hu`: optional white space and sign, then digits, as `strtoul` reads them, kept to
    /// 16 bits.
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    fn scan_unsigned_short(text: &mut &[u8]) -> Option<i64> {
        let mut rest = *text;
        while let [b' ' | b'\t' | b'\n' | 0x0b | 0x0c | b'\r', tail @ ..] = rest {
            rest = tail;
        }
        let negative = rest.first() == Some(&b'-');
        if matches!(rest.first(), Some(b'+' | b'-')) {
            rest = &rest[1..];
        }
        let digits = rest.iter().take_while(|byte| byte.is_ascii_digit()).count();
        if digits == 0 {
            return None;
        }
        let value = rest[..digits]
            .iter()
            .try_fold(0u64, |value, byte| {
                value.checked_mul(10)?.checked_add(u64::from(byte - b'0'))
            })
            .map_or(u64::MAX, |value| {
                if negative {
                    value.wrapping_neg()
                } else {
                    value
                }
            });
        *text = &rest[digits..];
        Some(i64::from(value as u16))
    }

    /// A time moved by whole 400-year cycles into the years the time zone database covers.
    fn in_range(time: i64) -> i64 {
        let low = days_from_civil(-9000, 1, 1) * MS_PER_DAY;
        let high = days_from_civil(9000, 1, 1) * MS_PER_DAY;
        if time < low {
            time + (low - time + CYCLE - 1) / CYCLE * CYCLE
        } else if time >= high {
            time - (time - high) / CYCLE * CYCLE - CYCLE
        } else {
            time
        }
    }

    fn named_offset(zone: &::jiff::tz::TimeZone, time: i64) -> i64 {
        let second = in_range(time).div_euclid(1000);
        let Ok(timestamp) = ::jiff::Timestamp::from_second(second) else {
            ::std::panic!("a time outside the time zone database's range")
        };
        i64::from(zone.to_offset(timestamp).seconds()) * 1000
    }

    /// The zone's offset (ms) at a UTC time value: V8's LocalOffsetInMs(time, is_utc).
    fn offset_at_utc(time: i64) -> i64 {
        match zone() {
            Zone::Fixed(offset) => *offset,
            Zone::Named(zone) => named_offset(zone, time),
        }
    }

    /// Convert to an explicit IANA zone without reading the host zone or clipping the
    /// shifted value. Unsupported IDs must never silently select UTC.
    pub fn in_zone(time: f64, id: &str) -> f64 {
        if time.is_nan() {
            return time;
        }
        let Some(zone) = system_zone(id) else {
            ::std::panic!("the time zone {id:?} is unavailable in the bundled time zone database")
        };
        time + named_offset(&zone, time as i64) as f64
    }

    /// The offset (ms) of a local time value: the offset before a transition for a skipped or
    /// repeated time, as V8 asks ICU for.
    fn offset_at_local(time: i64) -> i64 {
        match zone() {
            Zone::Fixed(offset) => *offset,
            Zone::Named(zone) => {
                let local = in_range(time);
                let days = local.div_euclid(MS_PER_DAY);
                let within = local.rem_euclid(MS_PER_DAY) / 1000;
                let (year, month, day) = year_month_day(days);
                let civil = ::jiff::civil::DateTime::new(
                    year as i16,
                    (month + 1) as i8,
                    day as i8,
                    (within / 3600) as i8,
                    (within / 60 % 60) as i8,
                    (within % 60) as i8,
                    0,
                );
                let Ok(civil) = civil else {
                    ::std::panic!("a local time outside the time zone database's range")
                };
                let offset = match zone.to_ambiguous_timestamp(civil).offset() {
                    ::jiff::tz::AmbiguousOffset::Unambiguous { offset } => offset,
                    ::jiff::tz::AmbiguousOffset::Gap { before, .. }
                    | ::jiff::tz::AmbiguousOffset::Fold { before, .. } => before,
                };
                i64::from(offset.seconds()) * 1000
            }
        }
    }

    /// LocalTime(t) of a valid time value.
    pub fn local(time: f64) -> f64 {
        if time.is_nan() {
            return time;
        }
        let time = time as i64;
        (time + offset_at_utc(time)) as f64
    }

    /// V8's SetLocalDateValue: UTC(t) of a local time value, clipped.
    pub fn utc(time: f64) -> f64 {
        if time.is_nan() || !(-MAX_LOCAL..=MAX_LOCAL).contains(&time) {
            return f64::NAN;
        }
        let time = time as i64;
        time_clip((time - offset_at_local(time)) as f64)
    }

    /// The local fields of a time value: year, month, date, hours, minutes, seconds,
    /// milliseconds and weekday (all NaN for an invalid date).
    fn fields(time: f64) -> [f64; 8] {
        super::__tsr_date::Date::fields_at(local(time))
    }

    pub fn full_year(time: f64) -> f64 {
        fields(time)[0]
    }
    pub fn year(time: f64) -> f64 {
        full_year(time) - 1900.0
    }
    pub fn month(time: f64) -> f64 {
        fields(time)[1]
    }
    pub fn date(time: f64) -> f64 {
        fields(time)[2]
    }
    pub fn hours(time: f64) -> f64 {
        fields(time)[3]
    }
    pub fn minutes(time: f64) -> f64 {
        fields(time)[4]
    }
    pub fn seconds(time: f64) -> f64 {
        fields(time)[5]
    }
    pub fn milliseconds(time: f64) -> f64 {
        fields(time)[6]
    }
    pub fn day(time: f64) -> f64 {
        fields(time)[7]
    }

    /// `getTimezoneOffset()`: whole minutes, truncated as V8's integer division does.
    pub fn timezone_offset(time: f64) -> f64 {
        if time.is_nan() {
            return f64::NAN;
        }
        let offset = offset_at_utc(time as i64);
        (-offset / 60_000) as f64
    }

    /// `new Date(year, month, date?, hours?, minutes?, seconds?, ms?)`: years 0 to 99 mean
    /// 1900 to 1999.
    pub fn make_local(args: &[f64]) -> f64 {
        let arg = |index: usize, default: f64| args.get(index).copied().unwrap_or(default);
        let year = legacy_year(arg(0, f64::NAN));
        let day = make_day(year, arg(1, 0.0), arg(2, 1.0));
        let time = make_time(arg(3, 0.0), arg(4, 0.0), arg(5, 0.0), arg(6, 0.0));
        utc(make_date(day, time))
    }

    fn legacy_year(year: f64) -> f64 {
        if !year.is_nan() {
            let y = integer(year);
            if (0.0..=99.0).contains(&y) {
                return 1900.0 + y;
            }
        }
        year
    }

    pub fn set_year(time: f64, year: f64) -> f64 {
        set_full_year(time, &[legacy_year(year)])
    }

    /// `setFullYear(year, month?, date?)`: an invalid date counts as +0.
    pub fn set_full_year(time: f64, args: &[f64]) -> f64 {
        let (mut month, mut date, mut within) = (0.0, 1.0, 0.0);
        if !time.is_nan() {
            let [_, m, d, ..] = fields(time);
            month = m;
            date = d;
            within = time_within_day(local(time));
        }
        if let Some(value) = args.get(1) {
            month = *value;
        }
        if let Some(value) = args.get(2) {
            date = *value;
        }
        utc(make_date(make_day(args[0], month, date), within))
    }

    /// `setMonth(month, date?)`.
    pub fn set_month(time: f64, args: &[f64]) -> f64 {
        if time.is_nan() {
            return time;
        }
        let [year, _, date, ..] = fields(time);
        let date = args.get(1).copied().unwrap_or(date);
        utc(make_date(
            make_day(year, args[0], date),
            time_within_day(local(time)),
        ))
    }

    /// `setDate(date)`.
    pub fn set_date(time: f64, date: f64) -> f64 {
        if time.is_nan() {
            return time;
        }
        let [year, month, ..] = fields(time);
        utc(make_date(
            make_day(year, month, date),
            time_within_day(local(time)),
        ))
    }

    /// The setters of the time of day: `first` is the index (0 hours ... 3 milliseconds) of
    /// the first field `args` gives.
    fn set_clock(time: f64, first: usize, args: &[f64]) -> f64 {
        if time.is_nan() {
            return time;
        }
        let fields = fields(time);
        let mut clock = [fields[3], fields[4], fields[5], fields[6]];
        for (index, value) in args.iter().enumerate() {
            clock[first + index] = *value;
        }
        let day = (local(time) / MS_PER_DAY as f64).floor();
        utc(make_date(
            day,
            make_time(clock[0], clock[1], clock[2], clock[3]),
        ))
    }

    pub fn set_hours(time: f64, args: &[f64]) -> f64 {
        set_clock(time, 0, args)
    }
    pub fn set_minutes(time: f64, args: &[f64]) -> f64 {
        set_clock(time, 1, args)
    }
    pub fn set_seconds(time: f64, args: &[f64]) -> f64 {
        set_clock(time, 2, args)
    }
    pub fn set_milliseconds(time: f64, args: &[f64]) -> f64 {
        set_clock(time, 3, args)
    }

    /// `toDateString()`: `Mon Jul 01 2024`, or `Invalid Date`.
    pub fn to_date_string(time: f64) -> Vec<u16> {
        let [year, month, date, .., weekday] = fields(time);
        if year.is_nan() {
            return "Invalid Date".encode_utf16().collect();
        }
        let year = format_year(year as i64);
        ::std::format!(
            "{} {} {:02} {year}",
            WEEKDAYS[weekday as usize],
            MONTHS[month as usize],
            date as i64
        )
        .encode_utf16()
        .collect()
    }

    // @helper host_date_text
    /// The zone names in the generated table are the names ICU uses in US English.
    /// Resolve the locale once, as ICU does, independently of the time zone.
    fn check_locale() {
        static CHECKED: OnceLock<()> = OnceLock::new();
        CHECKED.get_or_init(|| {
            #[cfg(windows)]
            let locale = ::current_locale::current_locale()
                .expect("cannot determine the Windows user locale for Date.toString()");
            #[cfg(not(windows))]
            let locale = ["LC_ALL", "LC_MESSAGES", "LANG"]
                .into_iter()
                .find_map(|key| ::std::env::var_os(key).filter(|s| !s.is_empty()))
                .map_or_else(|| String::from("C"), |s| s.to_string_lossy().into_owned());
            let language = locale.split(['.', '@']).next().unwrap_or_default();
            if !matches!(language.to_ascii_lowercase().as_str(), "en" | "en-us" | "en_us" | "c" | "posix") {
                ::std::panic!("Date time zone names are unavailable for locale {locale:?}; use toUTCString() or toISOString()");
            }
        });
    }

    /// V8 selects a zone name from a matching Gregorian year for instants outside
    /// the nonnegative signed 32-bit seconds range. The numeric offset and local
    /// fields still use the original instant.
    fn name_time(time: i64) -> i64 {
        if (0..=i64::from(i32::MAX) * 1000).contains(&time) {
            return time;
        }
        let (year, _, _) = year_month_day(time.div_euclid(MS_PER_DAY));
        let start = days_from_civil(year, 1, 1);
        let leap = days_from_civil(year + 1, 1, 1) - start == 366;
        let weekday = (start + 4).rem_euclid(7);
        let base = if leap { 1956 } else { 1967 };
        let equivalent = 2008 + (base + weekday * 12 - 2008).rem_euclid(28);
        time + (days_from_civil(equivalent, 1, 1) - start) * MS_PER_DAY
    }

    fn zone_name(time: i64) -> String {
        check_locale();
        match zone() {
            Zone::Fixed(offset) => {
                let sign = if *offset < 0 { '-' } else { '+' };
                let seconds = offset.abs() / 1000;
                let mut name = ::std::format!("GMT{sign}{:02}:{:02}", seconds / 3600, seconds / 60 % 60);
                if seconds % 60 != 0 {
                    name.push_str(&::std::format!(":{:02}", seconds % 60));
                }
                name
            }
            Zone::Named(zone) => {
                let id = zone.iana_name().expect("Date formatting requires a named time zone");
                let timestamp = ::jiff::Timestamp::from_second(name_time(time) / 1000)
                    .expect("equivalent year is in the time zone database");
                let dst = zone.to_offset_info(timestamp).dst().is_dst();
                let name = super::__tsr_host_date_names::lookup(id, dst)
                    .unwrap_or_else(|| ::std::panic!("no Date display name for zone {id:?}, DST={dst}"));
                String::from(name)
            }
        }
    }

    pub fn to_time_string(time: f64) -> Vec<u16> {
        if time.is_nan() {
            return "Invalid Date".encode_utf16().collect();
        }
        let [_, _, _, h, m, s, ..] = fields(time);
        let minutes = offset_at_utc(time as i64) / 60_000;
        let sign = if minutes < 0 { '-' } else { '+' };
        let offset = minutes.abs();
        ::std::format!(
            "{:02}:{:02}:{:02} GMT{sign}{:02}{:02} ({})",
            h as i64, m as i64, s as i64, offset / 60, offset % 60, zone_name(time as i64)
        )
        .encode_utf16()
        .collect()
    }

    pub fn to_string(time: f64) -> Vec<u16> {
        let mut date = to_date_string(time);
        if !time.is_nan() {
            date.push(u16::from(b' '));
            date.extend(to_time_string(time));
        }
        date
    }
    // @end-helper
}
