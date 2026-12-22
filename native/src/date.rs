#[allow(dead_code, clippy::all, clippy::pedantic)]
pub mod __tsr_date {
    //! JavaScript `Date` objects as V8 implements them: a shared, mutable time value (ms since
    //! the epoch, or NaN) behind an `Arc<DateValue>` handle, compared by identity.
    //! Local operations use the host time zone in `__tsr_host_localtime`.

    pub struct Date(::std::sync::Arc<DateValue>);

    struct DateValue {
        // Module initializers run lazily. A module-level copy must see the
        // initial value even if a setter ran before the copy's first use.
        initial: f64,
        time: ::std::sync::RwLock<f64>,
    }

    const MS_PER_DAY: f64 = 86_400_000.0;
    const MAX_TIME: f64 = 8.64e15;

    impl Date {
        /// `new Date(value)` of a number: the clipped time value.
        pub fn new(time: f64) -> Self {
            let initial = time_clip(time);
            Self(::std::sync::Arc::new(DateValue {
                initial,
                time: ::std::sync::RwLock::new(initial),
            }))
        }

        /// The object's identity, unique while a handle to it exists.
        pub fn identity(&self) -> usize {
            ::std::sync::Arc::as_ptr(&self.0) as usize
        }

        /// `new Date()`: the current time.
        pub fn current() -> Self {
            Self::new(now())
        }

        /// `new Date(date)`: a new object with the same time value.
        pub fn copy(&self) -> Self {
            Self::new(self.time())
        }

        pub fn copy_initial(&self) -> Self {
            Self::new(self.0.initial)
        }

        /// Even an invalid Date is an object. Calling this method evaluates the receiver.
        pub fn is_truthy(&self) -> bool {
            true
        }

        /// `getTime()` and `valueOf()`.
        pub fn time(&self) -> f64 {
            *self
                .0
                .time
                .read()
                .unwrap_or_else(::std::sync::PoisonError::into_inner)
        }

        fn store(&self, time: f64) -> f64 {
            let time = time_clip(time);
            *self
                .0
                .time
                .write()
                .unwrap_or_else(::std::sync::PoisonError::into_inner) = time;
            time
        }

        /// The UTC fields of the time value: `[year, month, date, hours, minutes, seconds,
        /// milliseconds, weekday]`, all NaN for an invalid date.
        fn fields(&self) -> [f64; 8] {
            Self::fields_at(self.time())
        }

        pub fn fields_at(time: f64) -> [f64; 8] {
            if time.is_nan() {
                return [f64::NAN; 8];
            }
            let ms = time as i64;
            let days = ms.div_euclid(86_400_000);
            let within = ms.rem_euclid(86_400_000);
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

        pub fn utc_full_year(&self) -> f64 {
            self.fields()[0]
        }
        pub fn utc_month(&self) -> f64 {
            self.fields()[1]
        }
        pub fn utc_date(&self) -> f64 {
            self.fields()[2]
        }
        pub fn utc_hours(&self) -> f64 {
            self.fields()[3]
        }
        pub fn utc_minutes(&self) -> f64 {
            self.fields()[4]
        }
        pub fn utc_seconds(&self) -> f64 {
            self.fields()[5]
        }
        pub fn utc_milliseconds(&self) -> f64 {
            self.fields()[6]
        }
        pub fn utc_day(&self) -> f64 {
            self.fields()[7]
        }

        /// `setTime(value)`.
        pub fn set_time(&self, time: f64) -> f64 {
            self.store(time)
        }

        /// `setUTCFullYear(year, month?, date?)`: an invalid date counts as +0.
        pub fn set_utc_full_year(&self, args: &[f64]) -> f64 {
            let time = self.time();
            let (mut month, mut date, mut within) = (0.0, 1.0, 0.0);
            if !time.is_nan() {
                let [_, m, d, ..] = self.fields();
                month = m;
                date = d;
                within = time_within_day(time);
            }
            if let Some(value) = args.get(1) {
                month = *value;
            }
            if let Some(value) = args.get(2) {
                date = *value;
            }
            self.store(make_date(make_day(args[0], month, date), within))
        }

        /// `setUTCMonth(month, date?)`.
        pub fn set_utc_month(&self, args: &[f64]) -> f64 {
            let time = self.time();
            if time.is_nan() {
                return time;
            }
            let [year, _, date, ..] = self.fields();
            let date = args.get(1).copied().unwrap_or(date);
            self.store(make_date(
                make_day(year, args[0], date),
                time_within_day(time),
            ))
        }

        /// `setUTCDate(date)`.
        pub fn set_utc_date(&self, date: f64) -> f64 {
            let time = self.time();
            if time.is_nan() {
                return time;
            }
            let [year, month, ..] = self.fields();
            self.store(make_date(
                make_day(year, month, date),
                time_within_day(time),
            ))
        }

        /// The setters of the time of day: `first` is the index (0 hours ... 3 milliseconds)
        /// of the first field `args` gives.
        fn set_clock(&self, first: usize, args: &[f64]) -> f64 {
            let time = self.time();
            if time.is_nan() {
                return time;
            }
            let fields = self.fields();
            let mut clock = [fields[3], fields[4], fields[5], fields[6]];
            for (index, value) in args.iter().enumerate() {
                clock[first + index] = *value;
            }
            let day = (time / MS_PER_DAY).floor();
            self.store(make_date(
                day,
                make_time(clock[0], clock[1], clock[2], clock[3]),
            ))
        }

        pub fn set_utc_hours(&self, args: &[f64]) -> f64 {
            self.set_clock(0, args)
        }
        pub fn set_utc_minutes(&self, args: &[f64]) -> f64 {
            self.set_clock(1, args)
        }
        pub fn set_utc_seconds(&self, args: &[f64]) -> f64 {
            self.set_clock(2, args)
        }
        pub fn set_utc_milliseconds(&self, ms: f64) -> f64 {
            self.set_clock(3, &[ms])
        }

        pub fn to_utc_string(&self) -> ::std::vec::Vec<u16> {
            let [year, month, date, hours, minutes, seconds, _, weekday] = self.fields();
            if year.is_nan() {
                return "Invalid Date".encode_utf16().collect();
            }
            format!(
                "{}, {:02} {} {} {:02}:{:02}:{:02} GMT",
                WEEKDAYS[weekday as usize],
                date as i64,
                MONTHS[month as usize],
                format_year(year as i64),
                hours as i64,
                minutes as i64,
                seconds as i64
            )
            .encode_utf16()
            .collect()
        }

        /// Unchecked path for modules without handlers. When errors are
        /// catchable the emitter converts `to_json()`'s None to a RangeError.
        pub fn to_iso_string(&self) -> ::std::vec::Vec<u16> {
            self.to_json().unwrap_or_else(|| {
                super::__tsr_uncaught::fail(format_args!("RangeError: Invalid time value"))
            })
        }

        /// `toJSON()` takes one snapshot, including when used by JSON.stringify.
        pub fn to_json(&self) -> Option<::std::vec::Vec<u16>> {
            let [year, month, date, hours, minutes, seconds, ms, _] = self.fields();
            if year.is_nan() {
                return None;
            }
            let year = year as i64;
            let year = if (0..=9999).contains(&year) {
                format!("{year:04}")
            } else if year < 0 {
                format!("-{:06}", -year)
            } else {
                format!("+{year:06}")
            };
            Some(
                format!(
                    "{year}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
                    month as i64 + 1,
                    date as i64,
                    hours as i64,
                    minutes as i64,
                    seconds as i64,
                    ms as i64
                )
                .encode_utf16()
                .collect(),
            )
        }

        pub fn to_json_with_key<T>(&self, _key: T) -> Option<::std::vec::Vec<u16>> {
            self.to_json()
        }
    }

    /// A resolved DateTimeFormat field or separator. Names depend on the locale and style.
    pub enum Part {
        Literal(&'static str),
        Year(bool),
        Month(bool),
        Day(bool),
        H11(bool),
        H12(bool),
        H23(bool),
        H24(bool),
        Minute(bool),
        Second(bool),
        Fraction(u32),
        MonthName(&'static [&'static str]),
        Weekday(&'static [&'static str; 7]),
        Period(&'static [&'static str; 2]),
        Flexible(&'static [[&'static str; 4]; 24]),
        /// A named zone's names: the labels, the label from each instant up to the last
        /// argument, and the label of each offset (seconds) from then on.
        ZoneName(
            &'static [&'static str],
            &'static [(i64, usize)],
            &'static [(i64, usize)],
            i64,
        ),
        Offset(
            &'static [&'static str; 3],
            bool,
            &'static [[&'static str; 3]; 2],
        ),
        Era(&'static [&'static str; 2]),
        /// A field of the Chinese and Dangi calendars by its names: the year of the 60-year
        /// cycle (0), the month with leap months after the others (1) or the day (2).
        Cyclic(u8, &'static [&'static str]),
    }

    pub const LATIN_DIGITS: &[char; 10] = &['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

    fn decimal(out: &mut String, digits: &[char; 10], value: i64, width: u32) {
        if value >= 10 || width > 1 {
            decimal(out, digits, value / 10, width.saturating_sub(1));
        }
        out.push(digits[(value % 10) as usize]);
    }

    pub enum CalendarKind {
        Hybrid,
        IslamicCivil,
        IslamicTbla,
        IslamicUmalqura,
        IslamicAstronomical,
        Chinese,
        Dangi,
        Alexandrian,
        Indian,
        Persian,
        Hebrew,
    }

    pub struct Calendar {
        pub kind: CalendarKind,
        pub eras: &'static [(i32, i32, bool, &'static str)],
        pub negative: &'static str,
        pub first: &'static str,
        pub overflow: &'static str,
        pub gematria: bool,
        /// The locale's first day of the week (1 for Sunday) and minimal days in the first week.
        pub week: [u8; 2],
    }

    // ICU's Buddhist, ROC and Japanese calendars switch to Gregorian dates
    // on 1582-10-15. Count four-year Julian cycles from March 1 of year 0.
    fn julian_date(days: i64) -> (i64, i64, i64) {
        let n = days + 719_470;
        let cycle_day = n.rem_euclid(1461);
        let year_in_cycle = (cycle_day / 365).min(3);
        let year = n.div_euclid(1461) * 4 + year_in_cycle;
        let day = cycle_day - 365 * year_in_cycle;
        let month = (5 * day + 2) / 153;
        (
            year + i64::from(month >= 10),
            (month + 2) % 12,
            day - (153 * month + 2) / 5 + 1,
        )
    }

    // Both tabular Islamic calendars have 11 leap days per 30 years.
    // Months alternate 30 and 29 days, with the leap day in month twelve.
    fn islamic_date(elapsed: i64) -> (i64, i64, i64) {
        let year = (30 * elapsed + 10_646).div_euclid(10_631);
        let day = elapsed - 354 * (year - 1) - (3 + 11 * year).div_euclid(30);
        let month = (2 * day / 59).min(11);
        (year, month, day - (59 * month + 1) / 2 + 1)
    }

    /// 1 Muharram AH 1300 and AH 1601, in days since 1970.
    const UMALQURA_START: i64 = -31_826;
    const UMALQURA_END: i64 = 74_839;

    /// ICU's Umm al-Qura month lengths for AH 1300 to 1600, read from Node.js's ICU: bit 11 is
    /// the first month, set when it has 30 days (else 29).
    const UMALQURA: [u16; 301] = [
            0xaaa, 0xd54, 0xec9, 0x6d4, 0x6ea, 0x36c, 0xaad, 0x555, 0x6a9, 0x792, 0xba9, 0x5d4,
            0xada, 0x55c, 0xd2d, 0x695, 0x74a, 0xb54, 0xb6a, 0x5ad, 0x4ae, 0xa4f, 0x517, 0x68b,
            0x6a5, 0xad5, 0x2d6, 0x95b, 0x49d, 0xa4d, 0xd26, 0xd95, 0x5ac, 0x9b6, 0x2ba, 0xa5b,
            0x52b, 0xa95, 0x6ca, 0xae9, 0x2f4, 0x976, 0x2b6, 0x956, 0xaca, 0xba4, 0xbd2, 0x5d9,
            0x2dc, 0x96d, 0x54d, 0xaa5, 0xb52, 0xba5, 0x5b4, 0x9b6, 0x557, 0x297, 0x54b, 0x6a3,
            0x752, 0xb65, 0x56a, 0xaab, 0x52b, 0xc95, 0xd4a, 0xda5, 0x5ca, 0xad6, 0x957, 0x4ab,
            0x94b, 0xaa5, 0xb52, 0xb6a, 0x575, 0x276, 0x8b7, 0x45b, 0x555, 0x5a9, 0x5b4, 0x9da,
            0x4dd, 0x26e, 0x936, 0xaaa, 0xd54, 0xdb2, 0x5d5, 0x2da, 0x95b, 0x4ab, 0xa55, 0xb49,
            0xb64, 0xb71, 0x5b4, 0xab5, 0xa55, 0xd25, 0xe92, 0xec9, 0x6d4, 0xae9, 0x96b, 0x4ab,
            0xa93, 0xd49, 0xda4, 0xdb2, 0xab9, 0x4ba, 0xa5b, 0x52b, 0xa95, 0xb2a, 0xb55, 0x55c,
            0x4bd, 0x23d, 0x91d, 0xa95, 0xb4a, 0xb5a, 0x56d, 0x2b6, 0x93b, 0x49b, 0x655, 0x6a9,
            0x754, 0xb6a, 0x56c, 0xaad, 0x555, 0xb29, 0xb92, 0xba9, 0x5d4, 0xada, 0x55a, 0xaab,
            0x595, 0x749, 0x764, 0xbaa, 0x5b5, 0x2b6, 0xa56, 0xe4d, 0xb25, 0xb52, 0xb6a, 0x5ad,
            0x2ae, 0x92f, 0x497, 0x64b, 0x6a5, 0x6ac, 0xad6, 0x55d, 0x49d, 0xa4d, 0xd16, 0xd95,
            0x5aa, 0x5b5, 0x2da, 0x95b, 0x4ad, 0x595, 0x6ca, 0x6e4, 0xaea, 0x4f5, 0x2b6, 0x956,
            0xaaa, 0xb54, 0xbd2, 0x5d9, 0x2ea, 0x96d, 0x4ad, 0xa95, 0xb4a, 0xba5, 0x5b2, 0x9b5,
            0x4d6, 0xa97, 0x547, 0x693, 0x749, 0xb55, 0x56a, 0xa6b, 0x52b, 0xa8b, 0xd46, 0xda3,
            0x5ca, 0xad6, 0x4db, 0x26b, 0x94b, 0xaa5, 0xb52, 0xb69, 0x575, 0x176, 0x8b7, 0x25b,
            0x52b, 0x565, 0x5b4, 0x9da, 0x4ed, 0x16d, 0x8b6, 0xaa6, 0xd52, 0xda9, 0x5d4, 0xada,
            0x95b, 0x4ab, 0x653, 0x729, 0x762, 0xba9, 0x5b2, 0xab5, 0x555, 0xb25, 0xd92, 0xec9,
            0x6d2, 0xae9, 0x56b, 0x4ab, 0xa55, 0xd29, 0xd54, 0xdaa, 0x9b5, 0x4ba, 0xa3b, 0x49b,
            0xa4d, 0xaaa, 0xad5, 0x2da, 0x95d, 0x45e, 0xa2e, 0xc9a, 0xd55, 0x6b2, 0x6b9, 0x4ba,
            0xa5d, 0x52d, 0xa95, 0xb52, 0xba8, 0xbb4, 0x5b9, 0x2da, 0x95a, 0xb4a, 0xda4, 0xed1,
            0x6e8, 0xb6a, 0x56d, 0x535, 0x695, 0xd4a, 0xda8, 0xdd4, 0x6da, 0x55b, 0x29d, 0x62b,
            0xb15, 0xb4a, 0xb95, 0x5aa, 0xaae, 0x92e, 0xc8f, 0x527, 0x695, 0x6aa, 0xad6, 0x55d,
            0x29d,
    ];

    // ICU's islamic-umalqura calendar follows the table, and outside it islamic-civil.
    fn umalqura_date(days: i64) -> (i64, i64, i64) {
        if !(UMALQURA_START..UMALQURA_END).contains(&days) {
            return islamic_date(days + 492_148);
        }
        let mut day = days - UMALQURA_START;
        for (index, mask) in UMALQURA.iter().enumerate() {
            let length = 348 + i64::from(mask.count_ones());
            if day >= length {
                day -= length;
                continue;
            }
            for month in 0..12 {
                let days_in_month = 29 + i64::from((mask >> (11 - month)) & 1);
                if day < days_in_month {
                    return (1300 + index as i64, month, day + 1);
                }
                day -= days_in_month;
            }
        }
        islamic_date(days + 492_148)
    }

    // @astronomy
    mod astronomy {
        pub fn islamic(_: i64, _: f64) -> (i64, i64, i64) {
            unreachable!()
        }
        pub fn chinese(_: bool, _: i64, _: [u8; 2]) -> Option<(i64, i64, i64, bool, i64)> {
            unreachable!()
        }
    }
    // @astronomy-end

    fn hebrew_leap(year: i64) -> bool {
        (7 * year + 1).rem_euclid(19) < 7
    }

    // The mean lunar month is 29 days, 12 hours and 793 parts of an hour.
    // Count months from year 1, then apply ICU's new-year postponements.
    fn hebrew_start(year: i64) -> i64 {
        const HOUR: i64 = 1080;
        const DAY: i64 = 24 * HOUR;
        let months = (235 * year - 234).div_euclid(19);
        let parts = months * (12 * HOUR + 793) + 11 * HOUR + 204;
        // ICU truncates the parts division and uses signed remainders for
        // dates before the Hebrew epoch, unlike the month count above.
        let day = months * 29 + parts / DAY;
        let delay = match day % 7 {
            2 | 4 | 6 => 1,
            1 if parts % DAY > 15 * HOUR + 204 && !hebrew_leap(year) => 2,
            0 if parts % DAY > 21 * HOUR + 589 && hebrew_leap(year - 1) => 1,
            _ => 0,
        };
        day + delay - 2_092_590
    }

    fn hebrew_date(days: i64) -> Option<(i64, i64, i64)> {
        // Estimate from the mean year, then locate the exact New Year.
        let mut year = ((days + 2_092_590) * 98_496).div_euclid(35_975_351) + 1;
        while days < hebrew_start(year) {
            year -= 1;
        }
        while days >= hebrew_start(year + 1) {
            year += 1;
        }
        let start = hebrew_start(year);
        let leap = hebrew_leap(year);
        let length = hebrew_start(year + 1) - start - if leap { 30 } else { 0 };
        let heshvan = if length == 355 { 30 } else { 29 };
        let kislev = if length == 353 { 29 } else { 30 };
        let mut day = days - start;
        // Common and leap years have separate label tables: Adar is
        // replaced by Adar I and II, and later numeric months shift.
        let mut month = if leap { 12 } else { 0 };
        for size in [
            30,
            heshvan,
            kislev,
            29,
            30,
            if leap { 30 } else { 0 },
            29,
            30,
            29,
            30,
            29,
            30,
            29,
        ] {
            if size == 0 {
                continue;
            }
            if day < size {
                return Some((year, month, day + 1));
            }
            month += 1;
            day -= size;
        }
        // ICU year 193151 has two extra days after Elul. Only a fragment
        // of the localized format is emitted when the month overflows.
        None
    }

    // Hebrew date styles spell out a number using the values of letters.
    // ICU reorders several combinations and uses final pe after hundreds.
    fn hebrew_group(out: &mut String, mut value: i64) {
        let mut text = String::new();
        while value >= 400 {
            text.push('ת');
            value -= 400;
        }
        match value {
            298 => text.push_str("רחצ"),
            304 if text.is_empty() => text.push_str("דש"),
            344 => text.push_str("שדמ"),
            _ => {
                text.push_str(["", "ק", "ר", "ש"][(value / 100) as usize]);
                match value % 100 {
                    15 => text.push_str("טו"),
                    16 => text.push_str("טז"),
                    80 if !text.is_empty() => text.push('ף'),
                    n => {
                        text.push_str(
                            ["", "י", "כ", "ל", "מ", "נ", "ס", "ע", "פ", "צ"][(n / 10) as usize],
                        );
                        text.push_str(
                            ["", "א", "ב", "ג", "ד", "ה", "ו", "ז", "ח", "ט"][(n % 10) as usize],
                        );
                    }
                }
            }
        }
        let last = text.pop().unwrap_or('״');
        if text.is_empty() {
            out.push(last);
            out.push('׳');
        } else {
            out.push_str(&text);
            out.push('״');
            out.push(last);
        }
    }

    fn hebrew_number(out: &mut String, year: i64) {
        let n = year.abs();
        if year < 0 {
            out.push('−');
        }
        let thousands = n / 1000;
        if thousands == 0 || (5001..6000).contains(&year) {
            hebrew_group(out, n % 1000);
        } else if n % 1000 == 0 {
            match thousands {
                1 => out.push_str("אלף"),
                2 => out.push_str("אלפיים"),
                _ => {
                    hebrew_group(out, thousands);
                    out.push_str(" אלפים");
                }
            }
        } else {
            hebrew_group(out, thousands);
            if thousands > 10 && thousands != 100 {
                out.push('׳');
            }
            hebrew_group(out, n % 1000);
        }
    }

    // ICU moves Nowruz a day earlier in these years. Found by comparing
    // every 33-year-cycle year start in the Date range with Node's Intl.
    fn persian_date(days: i64) -> (i64, i64, i64) {
        const EARLY: &[i64] = &[
            1503, 1602, 1635, 1668, 1701, 1734, 1767, 1800, 1833, 1866, 1899, 1932, 1965, 1998,
            2031, 2060, 2064, 2097, 2130, 2159, 2163, 2192, 2196, 2225, 2229, 2258, 2262, 2291,
            2295, 2324, 2328, 2357, 2361, 2390, 2394, 2423, 2427, 2456, 2460, 2489, 2493, 2522,
            2526, 2555, 2559, 2588, 2592, 2621, 2625, 2654, 2658, 2687, 2691, 2720, 2724, 2749,
            2753, 2757, 2782, 2786, 2790, 2819, 2823, 2848, 2852, 2856, 2881, 2885, 2889, 2914,
            2918, 2922, 2947, 2951, 2955, 2980, 2984, 2988,
        ];
        // Year 1 starts on epoch day -492268. Eight leap days in 33 years
        // give a cycle of 12053 days. Invert the uncorrected year start,
        // then check whether today is the first day of an early year.
        let start = |y: i64| 365 * (y - 1) + (8 * y + 21).div_euclid(33);
        let elapsed = days + 492_268;
        let mut year = (33 * elapsed + 12_056).div_euclid(12_053);
        if elapsed + 1 == start(year + 1) && EARLY.binary_search(&(year + 1)).is_ok() {
            year += 1;
        }
        let day = elapsed - start(year) + i64::from(EARLY.binary_search(&year).is_ok());
        if day < 186 {
            (year, day / 31, day % 31 + 1)
        } else {
            (year, 6 + (day - 186) / 30, (day - 186) % 30 + 1)
        }
    }

    // Coptic and Ethiopic calendars share twelve 30-day months and a final
    // five- or six-day month. The era table converts the Coptic year.
    fn alexandrian_date(days: i64) -> (i64, i64, i64) {
        let elapsed = days + 615_558;
        let year = (4 * elapsed + 1463).div_euclid(1461);
        let day = elapsed - 365 * (year - 1) - year.div_euclid(4);
        (year, day / 30, day % 30 + 1)
    }

    // Chaitra starts on day 81 of the Gregorian year. Its length changes
    // in leap years so that the following month always starts on April 21.
    fn indian_date(days: i64, mut year: i64) -> (i64, i64, i64) {
        if days < days_from_civil(year, 1, 1) + 80 {
            year -= 1;
        }
        let day = days - days_from_civil(year, 4, 21);
        if day < 0 {
            (year, 0, days - days_from_civil(year, 1, 1) - 79)
        } else if day < 155 {
            (year, 1 + day / 31, day % 31 + 1)
        } else {
            (year, 6 + (day - 155) / 30, (day - 155) % 30 + 1)
        }
    }

    pub fn format_locale(
        instant: f64,
        to_zone: impl Fn(f64) -> f64 + Copy,
        parts: &[Part],
        digits: &[char; 10],
        calendar: Option<&Calendar>,
    ) -> Vec<u16> {
        if instant.is_nan() {
            return "Invalid Date".encode_utf16().collect();
        }
        render(instant, to_zone, parts, digits, calendar)
            .0
            .encode_utf16()
            .collect()
    }

    /// `Intl.DateTimeFormat.prototype.formatToParts` of a valid time: each part's type (from
    /// `types`, one for each part) and text, separated by U+0001. As in V8, a field with no text
    /// (ICU's empty Coptic era before its epoch) is left out and the literals around it joined.
    /// On the days ICU cannot format (past Hebrew year 193151, far Chinese dates), where V8's
    /// formatToParts throws, a single part with no type and the text `format` gives.
    pub fn format_locale_parts(
        instant: f64,
        to_zone: impl Fn(f64) -> f64 + Copy,
        parts: &[Part],
        digits: &[char; 10],
        calendar: Option<&Calendar>,
        types: &[&str],
    ) -> Vec<Vec<u16>> {
        let (text, starts) = render(instant, to_zone, parts, digits, calendar);
        if starts.is_empty() {
            return ::std::vec![encode_part("", &text)];
        }
        let mut out: Vec<(&str, String)> = Vec::new();
        for (index, start) in starts.iter().enumerate() {
            let end = starts.get(index + 1).copied().unwrap_or(text.len());
            let kind = types.get(index).copied().unwrap_or("literal");
            let value = &text[*start..end];
            if value.is_empty() {
                continue;
            }
            match out.last_mut() {
                Some(("literal", last)) if kind == "literal" => last.push_str(value),
                _ => out.push((kind, String::from(value))),
            }
        }
        out.iter()
            .map(|(kind, value)| encode_part(kind, value))
            .collect()
    }

    /// A part of a range (src/transpile.mjs's `dateRanges`): literal text, or a part of one of
    /// the range's formats; from both times (0), the start (1) or the end (2), or from both and
    /// written as the end writes it (3).
    pub enum RangePart {
        Literal(&'static str, u8),
        Field(usize, usize, u8),
    }

    /// A format a range takes fields from: its parts and their types.
    pub type RangeFormat<'a> = (&'a [Part], &'a [&'a str]);

    const RANGE_SOURCES: [&str; 4] = ["shared", "startRange", "endRange", "shared"];

    /// `Intl.DateTimeFormat.prototype.formatRangeToParts` of two valid times: the template of the
    /// largest calendar field in which they differ (era, year, month, day, half of the day, hour,
    /// minute, second, millisecond, or none), each part's type, value and source separated by
    /// U+0001.
    pub fn format_locale_range_parts(
        start: f64,
        end: f64,
        to_zone: impl Fn(f64) -> f64 + Copy,
        formats: &[RangeFormat],
        digits: &[char; 10],
        calendar: Option<&Calendar>,
        templates: &[&[RangePart]],
    ) -> Vec<Vec<u16>> {
        let key = |instant: f64| {
            let [year, month, day, hour, minute, second, ms, _] =
                Date::fields_at(to_zone(instant)).map(|n| n as i64);
            [
                i64::from(year > 0),
                year,
                month,
                day,
                i64::from(hour >= 12),
                hour,
                minute,
                second,
                ms,
            ]
        };
        let (first, second) = (key(start), key(end));
        let category = first
            .iter()
            .zip(second.iter())
            .position(|(a, b)| a != b)
            .unwrap_or(9);
        let pieces = |instant: f64, (parts, _): &RangeFormat| {
            let (text, starts) = render(instant, to_zone, parts, digits, calendar);
            starts
                .iter()
                .enumerate()
                .map(|(index, at)| {
                    let stop = starts.get(index + 1).copied().unwrap_or(text.len());
                    String::from(&text[*at..stop])
                })
                .collect::<Vec<_>>()
        };
        let starts: Vec<Vec<String>> = formats.iter().map(|f| pieces(start, f)).collect();
        let ends: Vec<Vec<String>> = formats.iter().map(|f| pieces(end, f)).collect();
        let encode = |kind: &str, value: &str, source: u8| {
            let mut out = encode_part(kind, value);
            out.push(1);
            out.extend(RANGE_SOURCES[usize::from(source)].encode_utf16());
            out
        };
        templates
            .get(category)
            .copied()
            .unwrap_or_default()
            .iter()
            .map(|part| match *part {
                RangePart::Literal(text, source) => encode("literal", text, source),
                RangePart::Field(format, index, source) => {
                    let values = if source >= 2 { &ends } else { &starts };
                    let value = values[format].get(index).map_or("", String::as_str);
                    encode(formats[format].1.get(index).copied().unwrap_or("literal"), value, source)
                }
            })
            .collect()
    }

    /// `formatRange`: the parts' text, which V8 leaves unnormalized, but for a range of times
    /// that the format shows as one: that is `format`'s text, its narrow no-break spaces spaces.
    pub fn join_range_parts(parts: &[Vec<u16>]) -> Vec<u16> {
        let shared: Vec<u16> = "shared".encode_utf16().collect();
        let single = parts
            .iter()
            .all(|part| part.split(|unit| *unit == 1).nth(2) == Some(&shared[..]));
        parts
            .iter()
            .flat_map(|part| part.split(|unit| *unit == 1).nth(1).unwrap_or_default())
            .map(|&unit| {
                if single && unit == 0x202f {
                    u16::from(b' ')
                } else {
                    unit
                }
            })
            .collect()
    }

    fn encode_part(kind: &str, value: &str) -> Vec<u16> {
        let mut out: Vec<u16> = kind.encode_utf16().collect();
        out.push(1);
        out.extend(value.encode_utf16());
        out
    }

    /// The text of a valid time in a format, and where each part starts in it (none when the
    /// whole text replaces the parts).
    fn render(
        instant: f64,
        to_zone: impl Fn(f64) -> f64 + Copy,
        parts: &[Part],
        digits: &[char; 10],
        calendar: Option<&Calendar>,
    ) -> (String, Vec<usize>) {
        let time = to_zone(instant);
        let [
            mut year,
            mut month,
            mut day,
            hour,
            minute,
            second,
            ms,
            weekday,
        ] = Date::fields_at(time).map(|n| n as i64);
        let mut cyclic = [0; 3];
        let (era_year, era) = if let Some(calendar) = calendar {
            let days = (time as i64).div_euclid(86_400_000);
            (year, month, day) = match calendar.kind {
                CalendarKind::Hybrid if days < -141_427 => julian_date(days),
                CalendarKind::Hybrid => (year, month, day),
                CalendarKind::IslamicCivil => islamic_date(days + 492_148),
                CalendarKind::IslamicTbla => islamic_date(days + 492_149),
                CalendarKind::IslamicUmalqura => umalqura_date(days),
                CalendarKind::IslamicAstronomical => astronomy::islamic(days, instant),
                CalendarKind::Chinese | CalendarKind::Dangi => {
                    let korea = matches!(calendar.kind, CalendarKind::Dangi);
                    let Some((related, cycle, month, leap, day)) = astronomy::chinese(korea, days, calendar.week)
                    else {
                        return (String::from(calendar.overflow), Vec::new());
                    };
                    cyclic = [cycle - 1, month + if leap { 12 } else { 0 }, day - 1];
                    (related, month, day)
                }
                CalendarKind::Alexandrian => alexandrian_date(days),
                CalendarKind::Indian => indian_date(days, year),
                CalendarKind::Persian => persian_date(days),
                CalendarKind::Hebrew => match hebrew_date(days) {
                    Some(date) => date,
                    None => return (String::from(calendar.overflow), Vec::new()),
                },
            };
            let index = calendar
                .eras
                .partition_point(|era| i64::from(era.0) <= days)
                .saturating_sub(1);
            let (_, origin, reverse, name) = calendar.eras[index];
            let delta = year - i64::from(origin);
            (if reverse { -delta } else { delta }, Some(name))
        } else {
            // ISO year 0 is 1 BC, ISO year -1 is 2 BC.
            (if year > 0 { year } else { 1 - year }, None)
        };
        let mut out = String::new();
        let mut starts = Vec::with_capacity(parts.len());
        for part in parts {
            starts.push(out.len());
            let mut number = |n: i64, two| decimal(&mut out, digits, n, if two { 2 } else { 1 });
            match *part {
                Part::Literal(text) => out.push_str(text),
                Part::Year(_) if calendar.is_some_and(|c| c.gematria) => {
                    hebrew_number(&mut out, era_year)
                }
                Part::Day(_) if calendar.is_some_and(|c| c.gematria) => hebrew_group(&mut out, day),
                Part::Year(two) => {
                    if let Some(calendar) = calendar {
                        if era_year == 1 && !calendar.first.is_empty() {
                            out.push_str(calendar.first);
                            continue;
                        }
                        if era_year < 0 {
                            out.push_str(calendar.negative);
                        }
                    }
                    let n = era_year.abs();
                    decimal(
                        &mut out,
                        digits,
                        if two { n % 100 } else { n },
                        if two { 2 } else { 1 },
                    );
                }
                Part::Month(two) => number(month + 1, two),
                Part::Day(two) => number(day, two),
                Part::H11(two) => number(hour % 12, two),
                Part::H12(two) => number((hour + 11) % 12 + 1, two),
                Part::H23(two) => number(hour, two),
                Part::H24(two) => number((hour + 23) % 24 + 1, two),
                Part::Minute(two) => number(minute, two),
                Part::Second(two) => number(second, two),
                Part::Fraction(width) => {
                    let fraction = ms / 10_i64.pow(3 - width);
                    decimal(&mut out, digits, fraction, width);
                }
                Part::MonthName(names) => out.push_str(names[month as usize]),
                Part::Weekday(names) => out.push_str(names[weekday as usize]),
                Part::Period(names) => out.push_str(names[usize::from(hour >= 12)]),
                Part::Flexible(names) => {
                    let index = 2 * usize::from(minute != 0) + usize::from(second != 0);
                    out.push_str(names[hour as usize][index]);
                }
                Part::ZoneName(labels, starts, offsets, until) => {
                    let at = instant as i64;
                    let after = || {
                        let offset = (time - instant) as i64 / 1000;
                        offsets.iter().find(|entry| entry.0 == offset)
                    };
                    let entry = (at >= until).then(after).flatten().unwrap_or_else(|| {
                        let next = starts.partition_point(|entry| entry.0 <= at);
                        &starts[next.saturating_sub(1)]
                    });
                    out.push_str(labels[entry.1]);
                }
                Part::Offset([zero, east, west], long, punctuation) => {
                    let offset = (time - instant) as i64 / 1000;
                    if offset == 0 {
                        out.push_str(zero);
                        continue;
                    }
                    out.push_str(if offset > 0 { east } else { west });
                    let [separator, suffix, whole] = punctuation[usize::from(offset < 0)];
                    let seconds = offset.abs();
                    let width = if long { 2 } else { 1 };
                    decimal(&mut out, digits, seconds / 3600, width);
                    if !long && seconds % 3600 == 0 {
                        out.push_str(whole);
                        continue;
                    }
                    out.push_str(separator);
                    decimal(&mut out, digits, seconds / 60 % 60, 2);
                    if seconds % 60 != 0 {
                        out.push_str(separator);
                        decimal(&mut out, digits, seconds % 60, 2);
                    }
                    out.push_str(suffix);
                }
                Part::Era(names) => out.push_str(era.unwrap_or(names[usize::from(year > 0)])),
                Part::Cyclic(field, names) => {
                    let index = usize::try_from(cyclic[usize::from(field)]).unwrap_or(usize::MAX);
                    out.push_str(names.get(index).copied().unwrap_or_default());
                }
            }
        }
        (out, starts)
    }

    pub const WEEKDAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    pub const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];

    pub fn format_year(year: i64) -> String {
        if year < 0 {
            format!("{year:05}")
        } else {
            format!("{year:04}")
        }
    }

    impl ::core::clone::Clone for Date {
        fn clone(&self) -> Self {
            Self(::std::sync::Arc::clone(&self.0))
        }
    }

    /// JavaScript `===` on objects: the same Date object.
    impl ::core::cmp::PartialEq for Date {
        fn eq(&self, other: &Self) -> bool {
            ::std::sync::Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl ::core::cmp::Eq for Date {}

    impl ::core::fmt::Debug for Date {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            write!(f, "Date({})", self.time())
        }
    }

    /// V8's DoubleToInteger: NaN is 0, other values truncate.
    pub fn integer(value: f64) -> f64 {
        if value.is_nan() { 0.0 } else { value.trunc() }
    }

    /// TimeClip: NaN outside Ã‚Â±8.64e15 ms, else the integral part (as +0 for zeros).
    pub fn time_clip(time: f64) -> f64 {
        if (-MAX_TIME..=MAX_TIME).contains(&time) {
            integer(time) + 0.0
        } else {
            f64::NAN
        }
    }

    pub fn time_within_day(time: f64) -> f64 {
        time.rem_euclid(MS_PER_DAY)
    }

    /// V8's MakeTime.
    pub fn make_time(hours: f64, minutes: f64, seconds: f64, ms: f64) -> f64 {
        if !(hours.is_finite() && minutes.is_finite() && seconds.is_finite() && ms.is_finite()) {
            return f64::NAN;
        }
        integer(hours) * 3_600_000.0
            + integer(minutes) * 60_000.0
            + integer(seconds) * 1000.0
            + integer(ms)
    }

    /// V8's MakeDay: years beyond Ã‚Â±1,000,000 and months beyond Ã‚Â±10,000,000 are NaN.
    pub fn make_day(year: f64, month: f64, date: f64) -> f64 {
        if !((-1_000_000.0..=1_000_000.0).contains(&year)
            && (-10_000_000.0..=10_000_000.0).contains(&month)
            && date.is_finite())
        {
            return f64::NAN;
        }
        let mut y = year as i64;
        let mut m = month as i64;
        y += m / 12;
        m %= 12;
        if m < 0 {
            m += 12;
            y -= 1;
        }
        days_from_civil(y, m + 1, 1) as f64 + integer(date) - 1.0
    }

    /// V8's MakeDate.
    pub fn make_date(day: f64, time: f64) -> f64 {
        if !(day.is_finite() && time.is_finite()) {
            return f64::NAN;
        }
        if time == 0.0 && day != 0.0 {
            return day * MS_PER_DAY;
        }
        time + day * MS_PER_DAY
    }

    /// Days since 1970-01-01 of a proleptic Gregorian date (month 1-12).
    pub fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
        let year = if month <= 2 { year - 1 } else { year };
        let era = year.div_euclid(400);
        let yoe = year - era * 400;
        let mp = (month + 9) % 12;
        let doy = (153 * mp + 2) / 5 + day - 1;
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        era * 146_097 + doe - 719_468
    }

    /// The year, month (0-11) and date (1-31) of a day number.
    pub fn year_month_day(days: i64) -> (i64, i64, i64) {
        let z = days + 719_468;
        let era = z.div_euclid(146_097);
        let doe = z - era * 146_097;
        let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let day = doy - (153 * mp + 2) / 5 + 1;
        let month = if mp < 10 { mp + 3 } else { mp - 9 };
        let year = yoe + era * 400 + i64::from(month <= 2);
        (year, month - 1, day)
    }

    /// `Date.now()`: milliseconds since the epoch by the host clock (plus the time timers
    /// skipped, for a program compiled with `--virtual-clock`).
    pub fn now() -> f64 {
        let skipped = 0.0;
        // `wasm32`'s `std` has no clock: the host's `Date.now()`.
        #[cfg(target_arch = "wasm32")]
        let since = super::__tsr_js::epoch_ms();
        #[cfg(not(target_arch = "wasm32"))]
        let since = match ::std::time::SystemTime::now().duration_since(::std::time::UNIX_EPOCH) {
            Ok(since) => since.as_millis() as f64,
            Err(before) => {
                let before = before.duration();
                -(before.as_millis() as f64) - f64::from(before.subsec_nanos() % 1_000_000 != 0)
            }
        };
        skipped + since
    }

    /// `Date.UTC(year, month = 0, date = 1, hours = 0, minutes = 0, seconds = 0, ms = 0)`;
    /// years 0 to 99 mean 1900 to 1999.
    pub fn utc(args: &[f64]) -> f64 {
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
        time_clip(make_date(day, time))
    }

    /// A number token of V8's date string scanner: its value (at most nine significant
    /// digits) and length (leading zeros included).
    #[derive(Clone, Copy)]
    struct Number {
        value: i64,
        length: usize,
    }

    struct Scanner<'a> {
        text: &'a [u16],
        at: usize,
    }

    impl Scanner<'_> {
        fn peek(&self) -> Option<u16> {
            self.text.get(self.at).copied()
        }

        fn symbol(&mut self, symbol: u8) -> bool {
            if self.peek() == Some(u16::from(symbol)) {
                self.at += 1;
                true
            } else {
                false
            }
        }

        fn number(&mut self) -> Option<Number> {
            let start = self.at;
            while self.peek() == Some(u16::from(b'0')) {
                self.at += 1;
            }
            let (mut value, mut digits) = (0_i64, 0);
            while let Some(unit) = self.peek().filter(|unit| (0x30..=0x39).contains(unit)) {
                if digits < 9 {
                    value = value * 10 + i64::from(unit - 0x30);
                }
                digits += 1;
                self.at += 1;
            }
            (self.at > start).then(|| Number {
                value,
                length: self.at - start,
            })
        }

        fn fixed(&mut self, length: usize) -> Option<i64> {
            let start = self.at;
            match self.number() {
                Some(number) if number.length == length => Some(number.value),
                _ => {
                    self.at = start;
                    None
                }
            }
        }

        /// A whole word equal (ignoring case) to `letter`. V8's scanner reads a word as a run
        /// of code units from `A` up that are not white space.
        fn letter(&mut self, letter: u8) -> bool {
            match self.peek() {
                Some(unit) if unit < 0x80 && (unit as u8).to_ascii_lowercase() == letter => {
                    if self
                        .text
                        .get(self.at + 1)
                        .is_some_and(|next| word_unit(*next))
                    {
                        return false;
                    }
                    self.at += 1;
                    true
                }
                _ => false,
            }
        }

        fn end(&self) -> bool {
            self.at == self.text.len()
        }
    }

    /// V8's reading of up to three digits of milliseconds from a fraction.
    fn milliseconds(number: Number) -> i64 {
        let Number { mut value, length } = number;
        match length {
            1 => value * 100,
            2 => value * 10,
            3 => value,
            _ => {
                let mut length = length.min(9);
                while length > 3 {
                    value /= 10;
                    length -= 1;
                }
                value
            }
        }
    }

    type Parsed = ([i64; 7], Option<i64>);

    fn word_unit(unit: u16) -> bool {
        unit >= 0x41
            && !matches!(
                unit,
                0xA0 | 0x1680 | 0x2000..=0x200A | 0x202F | 0x205F | 0x3000 | 0xFEFF
            )
    }

    impl Scanner<'_> {
        /// Month names use only a three-letter prefix. All other keywords have to
        /// match the entire word. Never allocate in proportion to a word's length.
        fn word(&mut self) -> ([u8; 3], usize) {
            let start = self.at;
            let mut prefix = [0; 3];
            while let Some(unit) = self.peek().filter(|unit| word_unit(*unit)) {
                if let Some(slot) = prefix.get_mut(self.at - start) {
                    *slot = u8::try_from(unit).unwrap_or(255).to_ascii_lowercase();
                }
                self.at += 1;
            }
            (prefix, self.at - start)
        }

        fn skip_comment(&mut self) {
            let mut depth = 1usize;
            while let Some(ch) = self.peek() {
                self.at += 1;
                if ch == u16::from(b'(') {
                    depth += 1;
                } else if ch == u16::from(b')') {
                    depth -= 1;
                    if depth == 0 {
                        break;
                    }
                }
            }
        }
    }

    /// A numeric zone may be a single token (+5, -0430) or an hour with a
    /// separate minute token (+5:30). A named zone already has both parts.
    struct Zone {
        sign: i64,
        hours: i64,
        minutes: Option<i64>,
    }

    impl Zone {
        fn named(word: &[u8]) -> Option<Self> {
            let hours = match word {
                b"ut" | b"utc" | b"gmt" | b"z" => 0,
                b"edt" => 4,
                b"est" | b"cdt" => 5,
                b"cst" | b"mdt" => 6,
                b"mst" | b"pdt" => 7,
                b"pst" => 8,
                _ => return None,
            };
            Some(Self {
                sign: -1,
                hours,
                minutes: Some(0),
            })
        }

        fn numeric(scanner: &mut Scanner<'_>, sign: i64) -> Option<Self> {
            let Number { value, length } = scanner.number().unwrap_or(Number {
                value: 0,
                length: 0,
            });
            let (hours, minutes) = if scanner.symbol(b':') {
                (value, None)
            } else {
                match length {
                    1 | 2 => (value, Some(0)),
                    3 | 4 => (value / 100, Some(value % 100)),
                    _ => return None,
                }
            };
            Some(Self {
                sign,
                hours,
                minutes,
            })
        }

        fn seconds(self) -> Option<i64> {
            // Node's legacy offset arithmetic uses an unsigned 32-bit intermediate,
            // then requires the magnitude to fit a positive small integer.
            let seconds = (self.hours * 3600 + self.minutes.unwrap_or(0) * 60) as u32;
            (seconds <= i32::MAX as u32).then_some(self.sign * i64::from(seconds))
        }
    }

    /// Continue from the prefix already accepted by the ISO parser. In this grammar
    /// the meaning of a number depends on the unfinished clock or zone before it.
    fn legacy(mut scanner: Scanner<'_>, prefix: &[i64]) -> Option<Parsed> {
        let mut calendar = [1; 3];
        calendar[..prefix.len()].copy_from_slice(prefix);
        let mut dates = prefix.len();
        let mut month_name = None;
        let mut clock = [0; 4];
        let mut times = 0;
        let mut period = None;
        let mut zone: Option<Zone> = None;

        while let Some(ch) = scanner.peek() {
            let seen = dates != 0 || times != 0;
            if let Some(Number { value: n, .. }) = scanner.number() {
                if scanner.symbol(b':') {
                    *clock.get_mut(times)? = n;
                    times += 1;
                    if scanner.symbol(b':') {
                        if times != 1 {
                            return None;
                        }
                        times += 1;
                    } else {
                        scanner.symbol(b'.');
                    }
                    continue;
                }
                let in_clock = match times {
                    1 | 2 => n < 60,
                    3 => n < 1000,
                    _ => false,
                };
                if scanner.symbol(b'.') && in_clock {
                    clock[times] = n;
                    let ms = milliseconds(scanner.number()?);
                    if times < 3 {
                        clock[times + 1] = ms;
                    }
                    times = 4;
                } else if let Some(z) = zone.as_mut().filter(|z| z.minutes.is_none() && n < 60) {
                    z.minutes = Some(n);
                } else if in_clock {
                    clock[times] = n;
                    times = 4;
                    if let Some(next) = scanner.peek() {
                        // A completed clock may touch a sign or Z, but other words
                        // (including AM or PM) need a space first.
                        if scanner.letter(b'z') {
                            zone = Zone::named(b"z");
                        } else if !(matches!(next, 9..=13 | 32)
                            || (next >= 0x41 && !word_unit(next))
                            || next == u16::from(b'+')
                            || next == u16::from(b'-'))
                        {
                            return None;
                        }
                    }
                } else {
                    *calendar.get_mut(dates)? = n;
                    dates += 1;
                    scanner.symbol(b'-');
                }
            } else if word_unit(ch) {
                let (prefix, length) = scanner.word();
                if let Some(index) = MONTHS
                    .iter()
                    .position(|name| name.as_bytes().eq_ignore_ascii_case(&prefix))
                {
                    month_name = Some(index as i64 + 1);
                    scanner.symbol(b'-');
                    continue;
                }
                let word = if length <= 3 { &prefix[..length] } else { &[] };
                if times != 0 && matches!(word, b"am" | b"pm") {
                    period = Some(if word == b"pm" { 12 } else { 0 });
                } else if seen {
                    zone = Some(Zone::named(word)?);
                } else if scanner
                    .peek()
                    .is_some_and(|next| (0x30..=0x39).contains(&next))
                {
                    return None;
                }
            } else {
                scanner.at += 1;
                if ch == u16::from(b'(') {
                    scanner.skip_comment();
                } else if (ch == u16::from(b'+') || ch == u16::from(b'-'))
                    && (times != 0
                        || zone
                            .as_ref()
                            .is_some_and(|z| z.hours == 0 && z.minutes == Some(0)))
                {
                    zone = Some(Zone::numeric(
                        &mut scanner,
                        if ch == u16::from(b'-') { -1 } else { 1 },
                    )?);
                } else if seen && [b')', b'+', b'-'].map(u16::from).contains(&ch) {
                    return None;
                }
            }
        }

        if dates == 0 {
            return None;
        }
        let [first, second, third] = calendar;
        let day_first = (1..=31).contains(&first);
        let (mut year, month, day) = match (month_name, day_first) {
            (Some(month), true) => (second, month, first),
            (Some(month), false) => (first, month, second),
            (None, true) => (third, first, second),
            (None, false) => (first, second, third),
        };
        if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
            return None;
        }
        year += match year {
            0..=49 => 2000,
            50..=99 => 1900,
            _ => 0,
        };
        let [mut h, m, s, ms] = clock;
        if let Some(base) = period {
            if h > 12 {
                return None;
            }
            h = h % 12 + base;
        }
        if h > 24 || m > 59 || s > 59 || ms > 999 || (h == 24 && m + s + ms != 0) {
            return None;
        }
        let offset = match zone {
            Some(z) => Some(z.seconds()?),
            None => None,
        };
        Some(([year, month, day, h, m, s, ms], offset))
    }

    /// ISO date-only forms use UTC. Once a T separator has been accepted, a
    /// malformed ISO time is invalid and cannot fall back to the legacy grammar.
    fn parse_fields(text: &[u16]) -> Option<Parsed> {
        let mut scanner = Scanner { text, at: 0 };
        let mut fields = [0, 1, 1, 0, 0, 0, 0];
        let negative = scanner.symbol(b'-');
        let signed = negative || scanner.symbol(b'+');
        let Some(year) = scanner.fixed(if signed { 6 } else { 4 }) else {
            return legacy(scanner, &[]);
        };
        if negative && year == 0 {
            return legacy(scanner, &[]);
        }
        fields[0] = if negative { -year } else { year };
        let mut count = 1;
        for limit in [12, 31] {
            if !scanner.symbol(b'-') {
                break;
            }
            let start = scanner.at;
            let Some(value) = scanner.fixed(2).filter(|n| (1..=limit).contains(n)) else {
                scanner.at = start;
                return legacy(scanner, &fields[..count]);
            };
            fields[count] = value;
            count += 1;
        }
        if !scanner.letter(b't') {
            return if scanner.end() {
                Some((fields, Some(0)))
            } else {
                legacy(scanner, &fields[..count])
            };
        }
        let hours = scanner.fixed(2).filter(|hours| (0..=24).contains(hours))?;
        let midnight = hours == 24;
        fields[3] = hours;
        if !scanner.symbol(b':') {
            return None;
        }
        fields[4] = scanner
            .fixed(2)
            .filter(|minutes| (0..=59).contains(minutes) && !(midnight && *minutes > 0))?;
        if scanner.symbol(b':') {
            fields[5] = scanner
                .fixed(2)
                .filter(|seconds| (0..=59).contains(seconds) && !(midnight && *seconds > 0))?;
            if scanner.symbol(b'.') {
                let fraction = scanner
                    .number()
                    .filter(|fraction| !(midnight && fraction.value > 0))?;
                fields[6] = milliseconds(fraction);
            }
        }
        let mut offset = None;
        if scanner.letter(b'z') {
            offset = Some(0);
        } else if scanner.peek() == Some(u16::from(b'+')) || scanner.peek() == Some(u16::from(b'-'))
        {
            let sign = if scanner.peek() == Some(u16::from(b'+')) {
                1
            } else {
                -1
            };
            scanner.at += 1;
            let (hours, minutes) = if let Some(both) = scanner.fixed(4) {
                (both / 100, both % 100)
            } else {
                let hours = scanner.fixed(2)?;
                if !scanner.symbol(b':') {
                    return None;
                }
                (hours, scanner.fixed(2)?)
            };
            if !(0..=23).contains(&hours) || !(0..=59).contains(&minutes) {
                return None;
            }
            offset = Some(sign * (hours * 3600 + minutes * 60));
        }
        if !scanner.end() {
            return None;
        }
        Some((fields, offset))
    }

    /// V8 stops scanning a date at the first NUL code unit.
    pub fn parse(text: &[u16], local_to_utc: fn(f64) -> f64) -> f64 {
        let end = text
            .iter()
            .position(|&unit| unit == 0)
            .unwrap_or(text.len());
        match parse_fields(&text[..end]) {
            Some((fields, offset)) => {
                let [year, month, day, hours, minutes, seconds, ms] =
                    fields.map(|field| field as f64);
                let date = make_date(
                    make_day(year, month - 1.0, day),
                    make_time(hours, minutes, seconds, ms),
                );
                match offset {
                    Some(seconds) => time_clip(date - seconds as f64 * 1000.0),
                    None => local_to_utc(date),
                }
            }
            None => f64::NAN,
        }
    }
}
