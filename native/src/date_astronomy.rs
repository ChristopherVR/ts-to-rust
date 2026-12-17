    /// The calendars ICU computes from the positions of the sun and moon: the astronomical
    /// Islamic calendar (`islamic`, `islamic-rgsa`) and the Chinese and Korean (`dangi`) lunisolar
    /// calendars. A port of ICU4C 78's astro.cpp (CalendarAstronomer), islamcal.cpp, chnsecal.cpp
    /// and dangical.cpp, with the same floating-point operations in the same order, so that the
    /// platform's math library gives the results it gives Node.js's ICU. ICU's caches only
    /// memoize pure functions; these keep the same values.
    mod astronomy {
        use ::std::collections::HashMap;
        use ::std::sync::{Mutex, OnceLock};

        const PI: f64 = 3.14159265358979323846;
        const PI2: f64 = PI * 2.0;
        const SYNODIC_MONTH: f64 = 29.530588853;
        const TROPICAL_YEAR: f64 = 365.242191;
        const DAY_MS: f64 = 86_400_000.0;
        const MINUTE_MS: f64 = 60_000.0;
        const JULIAN_EPOCH_MS: f64 = -210_866_760_000_000.0;
        const JD_EPOCH: f64 = 2_447_891.5;

        fn normalize(value: f64, range: f64) -> f64 {
            value - range * (value / range).floor()
        }

        fn norm2pi(angle: f64) -> f64 {
            normalize(angle, PI * 2.0)
        }

        fn normpi(angle: f64) -> f64 {
            normalize(angle + PI, PI * 2.0) - PI
        }

        fn true_anomaly(mean_anomaly: f64, eccentricity: f64) -> f64 {
            let mut e = mean_anomaly;
            loop {
                let delta = e - eccentricity * e.sin() - mean_anomaly;
                e -= delta / (1.0 - eccentricity * e.cos());
                if delta.abs() <= 1e-5 {
                    break;
                }
            }
            2.0 * ((e / 2.0).tan() * ((1.0 + eccentricity) / (1.0 - eccentricity)).sqrt()).atan()
        }

        /// The sun's ecliptic longitude and mean anomaly at a time.
        fn sun(time: f64) -> (f64, f64) {
            let day = (time - JULIAN_EPOCH_MS) / DAY_MS - JD_EPOCH;
            let epoch_angle = norm2pi(PI2 / TROPICAL_YEAR * day);
            let eta = 279.403303 * PI / 180.0;
            let omega = 282.768422 * PI / 180.0;
            let mean_anomaly = norm2pi(epoch_angle + eta - omega);
            (norm2pi(true_anomaly(mean_anomaly, 0.016713) + omega), mean_anomaly)
        }

        fn sun_longitude(time: f64) -> f64 {
            sun(time).0
        }

        /// The moon's age at a time: its ecliptic longitude less the sun's (0 to 2 pi).
        fn moon_age(time: f64) -> f64 {
            let (sun_longitude, mean_anomaly_sun) = sun(time);
            let day = (time - JULIAN_EPOCH_MS) / DAY_MS - JD_EPOCH;
            let mean_longitude = norm2pi(13.1763966 * PI / 180.0 * day + 318.351648 * PI / 180.0);
            let mut mean_anomaly =
                norm2pi(mean_longitude - 0.1114041 * PI / 180.0 * day - 36.340410 * PI / 180.0);
            let evection =
                1.2739 * PI / 180.0 * (2.0 * (mean_longitude - sun_longitude) - mean_anomaly).sin();
            let annual = 0.1858 * PI / 180.0 * mean_anomaly_sun.sin();
            let a3 = 0.3700 * PI / 180.0 * mean_anomaly_sun.sin();
            mean_anomaly += evection - annual - a3;
            let center = 6.2886 * PI / 180.0 * mean_anomaly.sin();
            let a4 = 0.2140 * PI / 180.0 * (2.0 * mean_anomaly).sin();
            let mut longitude = mean_longitude + evection + center - annual + a4;
            longitude += 0.6583 * PI / 180.0 * (2.0 * (longitude - sun_longitude)).sin();
            let mut node = norm2pi(318.510107 * PI / 180.0 - 0.0529539 * PI / 180.0 * day);
            node -= 0.16 * PI / 180.0 * mean_anomaly_sun.sin();
            let y = (longitude - node).sin();
            let x = (longitude - node).cos();
            let ecliptic = (y * (5.145366 * PI / 180.0).cos()).atan2(x) + node;
            norm2pi(ecliptic - sun_longitude)
        }

        /// CalendarAstronomer::timeOfAngle: the next (or previous) time from `time` at which
        /// `angle` reaches `desired`, to within a minute.
        fn time_of_angle(angle: fn(f64) -> f64, mut time: f64, desired: f64, period: f64, next: bool) -> f64 {
            loop {
                let mut last_angle = angle(time);
                let mut delta =
                    (norm2pi(desired - last_angle) + if next { 0.0 } else { -PI2 }) * (period * DAY_MS) / PI2;
                let mut last_delta = delta;
                let start = time;
                time += delta.ceil();
                let restart = loop {
                    let now = angle(time);
                    let factor = (delta / normpi(now - last_angle)).abs();
                    delta = normpi(desired - now) * factor;
                    if delta.abs() > last_delta.abs() {
                        let step = (period * DAY_MS / 8.0).ceil();
                        break Some(start + if next { step } else { -step });
                    }
                    last_delta = delta;
                    last_angle = now;
                    time += delta.ceil();
                    if delta.abs() <= MINUTE_MS {
                        break None;
                    }
                };
                match restart {
                    Some(restart) => time = restart,
                    None => return time,
                }
            }
        }

        fn memo(cache: &'static OnceLock<Mutex<HashMap<i64, i64>>>, key: i64, compute: impl FnOnce() -> i64) -> i64 {
            let cache = cache.get_or_init(|| Mutex::new(HashMap::new()));
            if let Some(value) = cache.lock().map_or(None, |map| map.get(&key).copied()) {
                return value;
            }
            let value = compute();
            if let Ok(mut map) = cache.lock() {
                map.insert(key, value);
            }
            value
        }

        // --- The astronomical Islamic calendar (islamcal.cpp) ---

        const HIJRA_MILLIS: f64 = -42_521_587_200_000.0;
        /// The civil epoch (July 16, 622, Julian), which ICU's astronomical calendar also counts
        /// days from, in days since 1970.
        const CIVIL_EPOCH: i64 = 1_948_440 - 2_440_588;

        fn islamic_moon_age(time: f64) -> f64 {
            let age = moon_age(time) * 180.0 / PI;
            if age > 180.0 { age - 360.0 } else { age }
        }

        /// The day (from the epoch) a month (from the epoch) starts on: the day after the
        /// evening the moon's age turns positive.
        fn true_month_start(month: i32) -> i64 {
            static CACHE: OnceLock<Mutex<HashMap<i64, i64>>> = OnceLock::new();
            memo(&CACHE, i64::from(month), || {
                let mut origin = HIJRA_MILLIS + (f64::from(month) * SYNODIC_MONTH).floor() * DAY_MS;
                if islamic_moon_age(origin) >= 0.0 {
                    loop {
                        origin -= DAY_MS;
                        if islamic_moon_age(origin) < 0.0 {
                            break;
                        }
                    }
                } else {
                    loop {
                        origin += DAY_MS;
                        if islamic_moon_age(origin) >= 0.0 {
                            break;
                        }
                    }
                }
                let elapsed = (origin as i64 as f64 - HIJRA_MILLIS) as i64;
                // ICU's cache holds 32-bit values.
                i64::from((elapsed.div_euclid(86_400_000) + 1) as i32)
            })
        }

        /// The year, 0-based month and day of a local day (since 1970) at an instant: ICU
        /// guesses the month from the moon's age at the instant itself.
        pub fn islamic(day: i64, instant: f64) -> (i64, i64, i64) {
            let days = (day - CIVIL_EPOCH) as i32;
            let mut month = (f64::from(days) / SYNODIC_MONTH).floor() as i32;
            let start = (f64::from(month) * SYNODIC_MONTH).floor() as i32;
            if days - start >= 25 && islamic_moon_age(instant) > 0.0 {
                month += 1;
            }
            while true_month_start(month) > i64::from(days) {
                month -= 1;
            }
            let year = if month >= 0 { month / 12 + 1 } else { (month + 1) / 12 };
            let month = ((month % 12) + 12) % 12;
            let first = true_month_start(12 * (year - 1) + month);
            (i64::from(year), i64::from(month), i64::from(days) - first + 1)
        }

        // --- The Chinese and Dangi calendars (chnsecal.cpp, dangical.cpp) ---

        /// The zone ICU computes the calendar in: China's UTC+8, or for the Dangi calendar
        /// Korea's offsets since 1897 (whose dates are ICU's approximations).
        fn zone_offset(korea: bool, millis: f64) -> f64 {
            const HOUR: f64 = 3_600_000.0;
            if !korea {
                return 8.0 * HOUR;
            }
            let start = |year: i32| f64::from((year - 1970) * 365) * DAY_MS;
            if millis < start(1897) - 8.0 * HOUR {
                8.0 * HOUR
            } else if millis < start(1898) - 7.0 * HOUR {
                7.0 * HOUR
            } else if millis < start(1912) - 8.0 * HOUR {
                8.0 * HOUR
            } else {
                9.0 * HOUR
            }
        }

        fn days_to_millis(korea: bool, days: f64) -> f64 {
            let millis = days * DAY_MS;
            millis - zone_offset(korea, millis)
        }

        fn millis_to_days(korea: bool, millis: f64) -> f64 {
            ((millis + zone_offset(korea, millis)) / DAY_MS).floor()
        }

        fn winter_solstice(korea: bool, year: i64) -> i32 {
            static CHINA: OnceLock<Mutex<HashMap<i64, i64>>> = OnceLock::new();
            static KOREA: OnceLock<Mutex<HashMap<i64, i64>>> = OnceLock::new();
            memo(if korea { &KOREA } else { &CHINA }, year, || {
                let december = super::days_from_civil(year, 12, 1);
                let ms = days_to_millis(korea, december as f64);
                let solstice = time_of_angle(sun_longitude, ms, PI * 3.0 / 2.0, TROPICAL_YEAR, true);
                i64::from(millis_to_days(korea, solstice) as i32)
            }) as i32
        }

        fn new_moon_near(korea: bool, days: i32, after: bool) -> i32 {
            let ms = days_to_millis(korea, f64::from(days));
            millis_to_days(korea, time_of_angle(moon_age, ms, 0.0, SYNODIC_MONTH, after)) as i32
        }

        fn synodic_months_between(day1: i32, day2: i32) -> i32 {
            let months = f64::from(day2 - day1) / SYNODIC_MONTH;
            (months + if months >= 0.0 { 0.5 } else { -0.5 }) as i32
        }

        fn major_solar_term(korea: bool, days: i32) -> i32 {
            let longitude = sun_longitude(days_to_millis(korea, f64::from(days)));
            let term = ((6.0 * longitude / PI) as i32 + 2) % 12;
            if term < 1 { term + 12 } else { term }
        }

        fn has_no_major_solar_term(korea: bool, new_moon: i32) -> bool {
            major_solar_term(korea, new_moon)
                == major_solar_term(korea, new_moon_near(korea, new_moon + 25, true))
        }

        fn is_leap_month_between(korea: bool, first: i32, mut last: i32) -> bool {
            while last >= first {
                if has_no_major_solar_term(korea, last) {
                    return true;
                }
                last = new_moon_near(korea, last - 25, false);
            }
            false
        }

        fn new_year(korea: bool, year: i64) -> i32 {
            static CHINA: OnceLock<Mutex<HashMap<i64, i64>>> = OnceLock::new();
            static KOREA: OnceLock<Mutex<HashMap<i64, i64>>> = OnceLock::new();
            memo(if korea { &KOREA } else { &CHINA }, year, || {
                let before = winter_solstice(korea, year - 1);
                let after = winter_solstice(korea, year);
                let moon1 = new_moon_near(korea, before + 1, true);
                let moon2 = new_moon_near(korea, moon1 + 25, true);
                let moon11 = new_moon_near(korea, after + 1, false);
                let start = if synodic_months_between(moon1, moon11) == 12
                    && (has_no_major_solar_term(korea, moon1) || has_no_major_solar_term(korea, moon2))
                {
                    new_moon_near(korea, moon2 + 25, true)
                } else {
                    moon2
                };
                i64::from(start)
            }) as i32
        }

        /// ChineseCalendar's computeMonthInfo: the month (1 to 12) of a local day (since 1970) in
        /// a Gregorian year, the day its month starts on and whether it is a leap month. None
        /// where ICU fails: far from the present, where its solar model has drifted, the day can
        /// fall outside the winter solstices it computes around the year.
        fn month_info(korea: bool, year: i64, days: i32) -> Option<(i32, i32, bool)> {
            let mut solstice_after = winter_solstice(korea, year);
            let solstice_before = if days < solstice_after {
                winter_solstice(korea, year - 1)
            } else {
                let before = solstice_after;
                solstice_after = winter_solstice(korea, year + 1);
                before
            };
            if !(solstice_before <= days && days < solstice_after) {
                return None;
            }
            let first_moon = new_moon_near(korea, solstice_before + 1, true);
            let last_moon = new_moon_near(korea, solstice_after + 1, false);
            let this_moon = new_moon_near(korea, days + 1, false);
            let leap_year = synodic_months_between(first_moon, last_moon) == 12;
            let mut month = synodic_months_between(first_moon, this_moon);
            if leap_year && is_leap_month_between(korea, first_moon, this_moon) {
                month -= 1;
            }
            if month < 1 {
                month += 12;
            }
            let leap = leap_year
                && has_no_major_solar_term(korea, this_moon)
                && !is_leap_month_between(korea, first_moon, new_moon_near(korea, this_moon - 25, false));
            Some((month, this_moon, leap))
        }

        /// Whether ICU can compute the day a year's first month starts on.
        fn year_starts(korea: bool, year: i64) -> bool {
            static CHINA: OnceLock<Mutex<HashMap<i64, i64>>> = OnceLock::new();
            static KOREA: OnceLock<Mutex<HashMap<i64, i64>>> = OnceLock::new();
            memo(if korea { &KOREA } else { &CHINA }, year, || {
                let new_moon = new_moon_near(korea, new_year(korea, year), true);
                let (gregorian, _, _) = super::year_month_day(i64::from(new_moon));
                i64::from(month_info(korea, gregorian, new_moon).is_some())
            }) == 1
        }

        /// The date of a local day (since 1970): the related Gregorian year, the year of the
        /// 60-year cycle (1 to 60), the 0-based month, whether it is a leap month, and the day.
        /// None where ICU fails to compute the date's fields, which include the week of the
        /// year: that takes the length of the year the week falls in, by the locale's first day
        /// of the week (1 for Sunday) and minimal days in the first week.
        pub fn chinese(korea: bool, day: i64, week: [u8; 2]) -> Option<(i64, i64, i64, bool, i64)> {
            let days = day as i32;
            let (year, month, _) = super::year_month_day(day);
            let (lunar_month, this_moon, leap) = month_info(korea, year, days)?;
            let late = lunar_month < 11 || month >= 6;
            let related = year - 1 + i64::from(late);
            let cycle = (year + 2635 + i64::from(late)).rem_euclid(60) + 1;
            let mut new_year_day = new_year(korea, year);
            if days < new_year_day {
                new_year_day = new_year(korea, year - 1);
            }
            // Calendar::computeWeekFields (C's truncating division and remainder).
            let day_of_year = days - new_year_day + 1;
            let day_of_week = (day + 2_440_589).rem_euclid(7) as i32 + 1;
            let [first_day, minimal_days] = week.map(i32::from);
            let relative = (day_of_week - day_of_year + 7001 - first_day) % 7;
            let week_of_year = (day_of_year - 1 + relative) / 7 + i32::from(7 - relative >= minimal_days);
            let week_year = if week_of_year == 0 { related - 1 } else { related };
            if !year_starts(korea, week_year + 1) || !year_starts(korea, week_year) {
                return None;
            }
            Some((related, cycle, i64::from(lunar_month - 1), leap, i64::from(days - this_moon + 1)))
        }
    }
