/// The host's default locale, for the `Date` locale methods called without a locale
/// (`d.toLocaleDateString()`, `d.toLocaleString(undefined, options)`, see
/// docs/language/dates.md#the-default-locale). Embedded in generated code that uses it.
///
/// Node.js reads the default locale from ICU once: on Windows the user locale
/// (`GetUserDefaultLocaleName`), on Unix `LC_ALL`, `LC_MESSAGES` or `LANG` (with `C` and
/// `POSIX`, and no setting at all, meaning `en-US`, as V8 maps ICU's `en_US_POSIX`). On
/// `wasm32` it is the JavaScript host's own default (`Intl.DateTimeFormat().resolvedOptions()`).
/// The program carries the formats of the locales it was compiled for; another default locale
/// stops it with a panic rather than format the date differently from Node.js.
pub mod __tsr_host_locale {
    #![allow(dead_code)]

    use ::std::string::String;
    use ::std::sync::OnceLock;
    use ::std::vec::Vec;

    /// The default locale as a BCP 47 tag with its language and region only: `en_US.UTF-8`
    /// is `en-US`, and a language alone (`en`) is the language's default region, `en-US`
    /// (ICU formats both with the same data).
    pub fn default_tag() -> Vec<u16> {
        static TAG: OnceLock<String> = OnceLock::new();
        TAG.get_or_init(|| normalize(&host())).encode_utf16().collect()
    }

    fn normalize(locale: &str) -> String {
        let tag = locale.split(['.', '@']).next().unwrap_or_default().replace('_', "-");
        let mut parts = tag.split('-').filter(|part| !part.is_empty());
        let language = parts.next().unwrap_or_default().to_ascii_lowercase();
        if matches!(language.as_str(), "" | "c" | "posix") {
            return String::from("en-US");
        }
        // A script subtag (four letters) is kept; the region is the next two-letter or
        // three-digit subtag.
        let mut out = language.clone();
        for part in parts {
            if part.len() == 4 && part.bytes().all(|b| b.is_ascii_alphabetic()) {
                out.push('-');
                out.push_str(&part[..1].to_ascii_uppercase());
                out.push_str(&part[1..].to_ascii_lowercase());
            } else if part.len() == 2 && part.bytes().all(|b| b.is_ascii_alphabetic())
                || part.len() == 3 && part.bytes().all(|b| b.is_ascii_digit())
            {
                out.push('-');
                out.push_str(&part.to_ascii_uppercase());
                return out;
            } else {
                break;
            }
        }
        if out == "en" {
            return String::from("en-US");
        }
        out
    }

    #[cfg(windows)]
    fn host() -> String {
        ::current_locale::current_locale()
            .expect("cannot determine the Windows user locale for Date locale formatting")
    }

    #[cfg(all(not(windows), not(target_arch = "wasm32")))]
    fn host() -> String {
        ["LC_ALL", "LC_MESSAGES", "LANG"]
            .into_iter()
            .find_map(|key| ::std::env::var_os(key).filter(|value| !value.is_empty()))
            .map_or_else(|| String::from("C"), |value| value.to_string_lossy().into_owned())
    }

    #[cfg(target_arch = "wasm32")]
    fn host() -> String {
        use ::wasm_bindgen::JsValue;
        let format = ::js_sys::Intl::DateTimeFormat::new(&::js_sys::Array::new(), &::js_sys::Object::new());
        ::js_sys::Reflect::get(&format.resolved_options(), &JsValue::from_str("locale"))
            .ok()
            .and_then(|locale| locale.as_string())
            .unwrap_or_else(|| String::from("en-US"))
    }

    /// Whether `tag` or a leading part of it (`sr-Latn-RS`, `sr-Latn`, `sr`) is one of the
    /// tags of the space-separated `list`: the default locales with rules of their own.
    pub fn listed(tag: &[u16], list: &[u16]) -> bool {
        let tag = String::from_utf16_lossy(tag);
        let list = String::from_utf16_lossy(list);
        let mut prefix = tag.as_str();
        loop {
            if list.split(' ').any(|item| item == prefix) {
                return true;
            }
            match prefix.rfind('-') {
                Some(at) => prefix = &prefix[..at],
                None => return false,
            }
        }
    }

    /// The default locale is not one the program was compiled for: stop rather than format
    /// the date or number differently from Node.js.
    pub fn unsupported(tag: &[u16]) -> Vec<u16> {
        stop(tag)
    }

    /// `unsupported` where the result is a list of strings (`formatToParts`).
    pub fn unsupported_list(tag: &[u16]) -> Vec<Vec<u16>> {
        stop(tag)
    }

    /// `unsupported` where the result is a number (`Intl.Collator`'s `compare`) or a collator
    /// or segmenter (named by number).
    pub fn unsupported_number(tag: &[u16]) -> f64 {
        stop(tag)
    }

    fn stop(tag: &[u16]) -> ! {
        ::std::panic!(
            "Formatting, comparing or segmenting without a locale was compiled for the en-US default locale, but the host's default locale is {:?}; pass a locale",
            String::from_utf16_lossy(tag)
        )
    }
}
