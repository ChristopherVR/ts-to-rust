
#[allow(dead_code, clippy::all, clippy::pedantic)]
pub mod __tsr_date {
    //! JavaScript `Date` objects as V8 implements them: a shared, mutable time value (ms since
    //! the epoch, or NaN) behind an `Arc<RwLock<f64>>` handle, compared by identity.
    //! Local operations use the host time zone in `__tsr_host_localtime`.

    pub struct Date(::std::sync::Arc<::std::sync::RwLock<f64>>);

    const MS_PER_DAY: f64 = 86_400_000.0;
    const MAX_TIME: f64 = 8.64e15;

    impl Date {
        /// `new Date(value)` of a number: the clipped time value.
        pub fn new(time: f64) -> Self {
            Self(::std::sync::Arc::new(::std::sync::RwLock::new(time_clip(time))))
        }

        /// `new Date()`: the current time.
        pub fn current() -> Self {
            Self::new(now())
        }

        /// `new Date(date)`: a new object with the same time value.
        pub fn copy(&self) -> Self {
            Self::new(self.time())
        }

        /// Even an invalid Date is an object. Calling this method evaluates the receiver.
        pub fn is_truthy(&self) -> bool {
            true
        }

        /// `getTime()` and `valueOf()`.
        pub fn time(&self) -> f64 {
            *self.0.read().unwrap_or_else(::std::sync::PoisonError::into_inner)
        }

        fn store(&self, time: f64) -> f64 {
            let time = time_clip(time);
            *self.0.write().unwrap_or_else(::std::sync::PoisonError::into_inner) = time;
            time
        }

        /// The UTC fields of the time value: `[year, month, date, hours, minutes, seconds,
        /// milliseconds, weekday]`, all NaN for an invalid date.
        fn fields(&self) -> [f64; 8] {
            let time = self.time();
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
            self.store(make_date(make_day(year, args[0], date), time_within_day(time)))
        }

        /// `setUTCDate(date)`.
        pub fn set_utc_date(&self, date: f64) -> f64 {
            let time = self.time();
            if time.is_nan() {
                return time;
            }
            let [year, month, ..] = self.fields();
            self.store(make_date(make_day(year, month, date), time_within_day(time)))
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
                WEEKDAYS[weekday as usize], date as i64, MONTHS[month as usize],
                format_year(year as i64), hours as i64, minutes as i64, seconds as i64
            )
            .encode_utf16()
            .collect()
        }

        /// `toISOString()`: a RangeError (a panic here) for an invalid date.
        pub fn to_iso_string(&self) -> ::std::vec::Vec<u16> {
            let [year, month, date, hours, minutes, seconds, ms, _] = self.fields();
            if year.is_nan() {
                ::core::panic!("RangeError: Invalid time value");
            }
            let year = year as i64;
            let year = if (0..=9999).contains(&year) {
                format!("{year:04}")
            } else if year < 0 {
                format!("-{:06}", -year)
            } else {
                format!("+{year:06}")
            };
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
            .collect()
        }
    }

    pub const WEEKDAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    pub const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];

    pub fn format_year(year: i64) -> String {
        if year < 0 { format!("{year:05}") } else { format!("{year:04}") }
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
        if value.is_nan() {
            0.0
        } else {
            value.trunc()
        }
    }

    /// TimeClip: NaN outside ±8.64e15 ms, else the integral part (as +0 for zeros).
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
        integer(hours) * 3_600_000.0 + integer(minutes) * 60_000.0 + integer(seconds) * 1000.0
            + integer(ms)
    }

    /// V8's MakeDay: years beyond ±1,000,000 and months beyond ±10,000,000 are NaN.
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
        let now = ::std::time::SystemTime::now();
        skipped
            + match now.duration_since(::std::time::UNIX_EPOCH) {
                Ok(since) => since.as_millis() as f64,
                Err(before) => {
                    let before = before.duration();
                    -(before.as_millis() as f64)
                        - f64::from(before.subsec_nanos() % 1_000_000 != 0)
                }
            }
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
            let is_word = |unit: u16| {
                unit >= 0x41
                    && !matches!(
                        unit,
                        0xA0 | 0x1680 | 0x2000..=0x200A | 0x2028 | 0x2029 | 0x202F | 0x205F
                            | 0x3000 | 0xFEFF
                    )
            };
            match self.peek() {
                Some(unit) if unit < 0x80 && (unit as u8).to_ascii_lowercase() == letter => {
                    if self.text.get(self.at + 1).is_some_and(|next| is_word(*next)) {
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

    /// Why a string is not the ISO format: invalid (NaN), or another format that V8's legacy
    /// parser would read.
    enum Failure {
        Invalid,
        Legacy,
    }

    /// V8's ES5 date-time parser: `[year, month, day, hours, minutes, seconds, ms]` and the
    /// offset in seconds (`None` for local time).
    fn parse_iso(text: &[u16]) -> Result<([i64; 7], Option<i64>), Failure> {
        let mut scanner = Scanner { text, at: 0 };
        let mut fields = [0, 1, 1, 0, 0, 0, 0];
        if scanner.peek() == Some(u16::from(b'+')) || scanner.peek() == Some(u16::from(b'-')) {
            let negative = scanner.peek() == Some(u16::from(b'-'));
            scanner.at += 1;
            let year = scanner.fixed(6).ok_or(Failure::Legacy)?;
            if negative && year == 0 {
                return Err(Failure::Legacy);
            }
            fields[0] = if negative { -year } else { year };
        } else {
            fields[0] = scanner.fixed(4).ok_or(Failure::Legacy)?;
        }
        if scanner.symbol(b'-') {
            fields[1] = scanner
                .fixed(2)
                .filter(|month| (1..=12).contains(month))
                .ok_or(Failure::Legacy)?;
            if scanner.symbol(b'-') {
                fields[2] = scanner
                    .fixed(2)
                    .filter(|day| (1..=31).contains(day))
                    .ok_or(Failure::Legacy)?;
            }
        }
        if !scanner.letter(b't') {
            return if scanner.end() {
                Ok((fields, Some(0)))
            } else {
                Err(Failure::Legacy)
            };
        }
        let hours = scanner
            .fixed(2)
            .filter(|hours| (0..=24).contains(hours))
            .ok_or(Failure::Invalid)?;
        let midnight = hours == 24;
        fields[3] = hours;
        if !scanner.symbol(b':') {
            return Err(Failure::Invalid);
        }
        fields[4] = scanner
            .fixed(2)
            .filter(|minutes| (0..=59).contains(minutes) && !(midnight && *minutes > 0))
            .ok_or(Failure::Invalid)?;
        if scanner.symbol(b':') {
            fields[5] = scanner
                .fixed(2)
                .filter(|seconds| (0..=59).contains(seconds) && !(midnight && *seconds > 0))
                .ok_or(Failure::Invalid)?;
            if scanner.symbol(b'.') {
                let fraction = scanner
                    .number()
                    .filter(|fraction| !(midnight && fraction.value > 0))
                    .ok_or(Failure::Invalid)?;
                fields[6] = milliseconds(fraction);
            }
        }
        let mut offset = None;
        if scanner.letter(b'z') {
            offset = Some(0);
        } else if scanner.peek() == Some(u16::from(b'+')) || scanner.peek() == Some(u16::from(b'-'))
        {
            let sign = if scanner.peek() == Some(u16::from(b'+')) { 1 } else { -1 };
            scanner.at += 1;
            let (hours, minutes) = if let Some(both) = scanner.fixed(4) {
                (both / 100, both % 100)
            } else {
                let hours = scanner.fixed(2).ok_or(Failure::Invalid)?;
                if !scanner.symbol(b':') {
                    return Err(Failure::Invalid);
                }
                (hours, scanner.fixed(2).ok_or(Failure::Invalid)?)
            };
            if !(0..=23).contains(&hours) || !(0..=59).contains(&minutes) {
                return Err(Failure::Invalid);
            }
            offset = Some(sign * (hours * 3600 + minutes * 60));
        }
        if !scanner.end() {
            return Err(Failure::Invalid);
        }
        Ok((fields, offset))
    }

    /// `Date.parse(text)` of the ISO formats of the Date Time String Format, as V8 reads them.
    /// Only date-times without offsets require the host's time zone.
    pub fn parse(text: &[u16], local_to_utc: fn(f64) -> f64) -> f64 {
        match parse_iso(text) {
            Ok((fields, offset)) => {
                let [year, month, day, hours, minutes, seconds, ms] = fields.map(|field| field as f64);
                let date = make_date(
                    make_day(year, month - 1.0, day),
                    make_time(hours, minutes, seconds, ms),
                );
                match offset {
                    Some(seconds) => time_clip(date - seconds as f64 * 1000.0),
                    None => local_to_utc(date),
                }
            }
            Err(Failure::Invalid) => f64::NAN,
            Err(Failure::Legacy) => ::core::panic!(
                "unsupported Date string {:?}: only the ISO date-time format is supported",
                String::from_utf16_lossy(text)
            ),
        }
    }
}
