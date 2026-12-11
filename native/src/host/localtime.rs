/// Local time for `Date`: the host time zone's offsets, and the local-time getters, setters and
/// constructor computed from them as V8 does, embedded in generated code that uses them (see
/// docs/language/dates.md).
///
/// The time zone is read once, when first needed, as Node.js reads it: a non-empty `TZ`
/// environment variable names an ICU time zone (an IANA name, matched exactly, one of ICU's
/// three-letter aliases such as `PST`, or a custom `GMT+hh:mm` zone), and any other value is
/// ICU's `Etc/Unknown`, which is UTC. Without `TZ` it is the system's zone (`/etc/localtime`
/// on Unix, the Windows time zone mapped to its IANA zone). Offsets come from the `jiff`
/// crate with its bundled copy of the IANA time zone database, pinned to the release Node.js 24
/// bundles (2025c). A UTC time converts to local time with the zone's offset at that instant;
/// a local time converts back with the offset in effect before a transition, as V8 asks ICU for
/// (a skipped local time moves forward, a repeated one is the first of the two).
pub mod __tsr_host_localtime {
    #![allow(dead_code)]

    use super::__tsr_date::{
        days_from_civil, integer, make_date, make_day, make_time, time_clip, time_within_day,
        year_month_day,
    };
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

    /// The zone a `TZ` value names, as ICU resolves it.
    fn named(id: &str) -> Zone {
        if let Some(offset) = custom(id) {
            return Zone::Fixed(offset);
        }
        if id.starts_with("SystemV/") {
            ::std::panic!(
                "the time zone {id:?} is not supported by compiled code (ICU's SystemV zones)"
            );
        }
        let name = ALIASES
            .iter()
            .find(|(alias, _)| *alias == id)
            .map_or(id, |(_, name)| name);
        match ::jiff::tz::TimeZone::get(name) {
            // ICU matches names exactly, the database ignoring case.
            Ok(zone) if zone.iana_name() == Some(name) && name != "Factory" => Zone::Named(zone),
            _ => Zone::Fixed(0),
        }
    }

    fn zone() -> &'static Zone {
        static ZONE: OnceLock<Zone> = OnceLock::new();
        ZONE.get_or_init(|| match ::std::env::var_os("TZ") {
            Some(id) if id.is_empty() => ::std::panic!(
                "an empty TZ environment variable is not supported by compiled code; unset it"
            ),
            Some(id) => named(&String::from_utf8_lossy(id.as_encoded_bytes())),
            None => match ::jiff::tz::TimeZone::try_system() {
                Ok(zone) => Zone::Named(zone),
                Err(error) => ::std::panic!("cannot read the system time zone: {error}"),
            },
        })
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

    /// The zone's offset (ms) at a UTC time value: V8's LocalOffsetInMs(time, is_utc).
    fn offset_at_utc(time: i64) -> i64 {
        match zone() {
            Zone::Fixed(offset) => *offset,
            Zone::Named(zone) => {
                let second = in_range(time).div_euclid(1000);
                let Ok(timestamp) = ::jiff::Timestamp::from_second(second) else {
                    ::std::panic!("a time outside the time zone database's range")
                };
                i64::from(zone.to_offset(timestamp).seconds()) * 1000
            }
        }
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
    fn local(time: f64) -> f64 {
        let time = time as i64;
        (time + offset_at_utc(time)) as f64
    }

    /// V8's SetLocalDateValue: UTC(t) of a local time value, clipped.
    fn utc(time: f64) -> f64 {
        if time.is_nan() || !(-MAX_LOCAL..=MAX_LOCAL).contains(&time) {
            return f64::NAN;
        }
        let time = time as i64;
        time_clip((time - offset_at_local(time)) as f64)
    }

    /// The local fields of a time value: year, month, date, hours, minutes, seconds,
    /// milliseconds and weekday (all NaN for an invalid date).
    fn fields(time: f64) -> [f64; 8] {
        if time.is_nan() {
            return [f64::NAN; 8];
        }
        let local = local(time) as i64;
        let days = local.div_euclid(MS_PER_DAY);
        let within = local.rem_euclid(MS_PER_DAY);
        let (year, month, day) = year_month_day(days);
        [
            year as f64,
            month as f64,
            day as f64,
            (within / 3_600_000) as f64,
            (within / 60_000 % 60) as f64,
            (within / 1000 % 60) as f64,
            (within % 1000) as f64,
            (days + 4).rem_euclid(7) as f64,
        ]
    }

    pub fn full_year(time: f64) -> f64 {
        fields(time)[0]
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
        let mut year = arg(0, f64::NAN);
        if !year.is_nan() {
            let y = integer(year);
            if (0.0..=99.0).contains(&y) {
                year = 1900.0 + y;
            }
        }
        let day = make_day(year, arg(1, 0.0), arg(2, 1.0));
        let time = make_time(arg(3, 0.0), arg(4, 0.0), arg(5, 0.0), arg(6, 0.0));
        utc(make_date(day, time))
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

    const WEEKDAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];

    /// `toDateString()`: `Mon Jul 01 2024`, or `Invalid Date`.
    pub fn to_date_string(time: f64) -> Vec<u16> {
        let [year, month, date, .., weekday] = fields(time);
        if year.is_nan() {
            return "Invalid Date".encode_utf16().collect();
        }
        let year = year as i64;
        let year = if year < 0 {
            ::std::format!("{year:05}")
        } else {
            ::std::format!("{year:04}")
        };
        ::std::format!(
            "{} {} {:02} {year}",
            WEEKDAYS[weekday as usize],
            MONTHS[month as usize],
            date as i64
        )
        .encode_utf16()
        .collect()
    }
}
