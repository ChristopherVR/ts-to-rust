/// Web Crypto (`crypto.getRandomValues`, `crypto.randomUUID`, `crypto.subtle`), embedded in
/// generated code that uses it (see docs/language/host-apis.md).
///
/// Random bytes come from the operating system (`getrandom`); digests, HMAC and AES-CBC from
/// the RustCrypto crates. Errors are the `DOMException`s Node.js rejects with, and promises
/// settle when Node.js's do: argument errors at once or one job later, finished operations in
/// a host task (a macrotask, as Node.js's thread pool completes them).
pub mod __tsr_host_crypto {
    #![allow(dead_code)]

    use super::__tsr_error::Error;
    use ::std::vec::Vec;

    fn dom_exception(name: &str, message: &str) -> Error {
        Error::dom_exception(name, message.encode_utf16().collect())
    }

    /// The global `crypto` object.
    #[derive(Clone, Debug, Default, PartialEq, Eq)]
    pub struct Crypto;

    /// `crypto.subtle`.
    #[derive(Clone, Debug, Default, PartialEq, Eq)]
    pub struct Subtle;

    /// `crypto.subtle` of a `crypto` object.
    pub fn subtle(_: Crypto) -> Subtle {
        Subtle
    }

    // @helper host_random
    /// An element of an integer typed array `getRandomValues` fills.
    pub trait RandomElement: Copy {
        const SIZE: usize;
        fn from_bytes(bytes: &[u8]) -> Self;
    }

    impl RandomElement for u8 {
        const SIZE: usize = 1;
        fn from_bytes(bytes: &[u8]) -> Self {
            bytes[0]
        }
    }

    impl RandomElement for i8 {
        const SIZE: usize = 1;
        fn from_bytes(bytes: &[u8]) -> Self {
            Self::from_ne_bytes([bytes[0]])
        }
    }

    impl RandomElement for u16 {
        const SIZE: usize = 2;
        fn from_bytes(bytes: &[u8]) -> Self {
            Self::from_ne_bytes([bytes[0], bytes[1]])
        }
    }

    impl RandomElement for i16 {
        const SIZE: usize = 2;
        fn from_bytes(bytes: &[u8]) -> Self {
            Self::from_ne_bytes([bytes[0], bytes[1]])
        }
    }

    impl RandomElement for u32 {
        const SIZE: usize = 4;
        fn from_bytes(bytes: &[u8]) -> Self {
            Self::from_ne_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
        }
    }

    impl RandomElement for i32 {
        const SIZE: usize = 4;
        fn from_bytes(bytes: &[u8]) -> Self {
            Self::from_ne_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
        }
    }

    fn random_bytes(bytes: &mut [u8]) {
        ::getrandom::fill(bytes).expect("the operating system provides random bytes");
    }

    /// `crypto.getRandomValues(values)`: fills an integer typed array of at most 65536 bytes
    /// with cryptographically strong random values.
    pub fn get_random_values<T: RandomElement>(
        _: Crypto,
        values: &mut [T],
    ) -> Result<(), Error> {
        let size = values.len() * T::SIZE;
        if size > 65_536 {
            return Err(dom_exception(
                "QuotaExceededError",
                "The requested length exceeds 65,536 bytes",
            ));
        }
        let mut bytes = ::std::vec![0_u8; size];
        random_bytes(&mut bytes);
        for (value, chunk) in values.iter_mut().zip(bytes.chunks_exact(T::SIZE)) {
            *value = T::from_bytes(chunk);
        }
        Ok(())
    }

    /// `crypto.getRandomValues(new T(length))`: the filled array.
    pub fn random_array<T: RandomElement>(
        crypto: Crypto,
        mut values: Vec<T>,
    ) -> Result<Vec<T>, Error> {
        get_random_values(crypto, &mut values)?;
        Ok(values)
    }

    /// `crypto.randomUUID()`: a random version 4 UUID in lowercase hexadecimal.
    pub fn random_uuid(_: Crypto) -> Vec<u16> {
        let mut bytes = [0_u8; 16];
        random_bytes(&mut bytes);
        bytes[6] = (bytes[6] & 0x0F) | 0x40;
        bytes[8] = (bytes[8] & 0x3F) | 0x80;
        let mut out = Vec::with_capacity(36);
        for (index, byte) in bytes.iter().enumerate() {
            if matches!(index, 4 | 6 | 8 | 10) {
                out.push(u16::from(b'-'));
            }
            for nibble in [byte >> 4, byte & 0x0F] {
                out.push(u16::from(b"0123456789abcdef"[usize::from(nibble)]));
            }
        }
        out
    }
    // @end-helper

    // @helper host_subtle
    use super::__tsr_async::{Promise, host_ready};
    use ::std::sync::Arc;

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum Hash {
        Sha1,
        Sha256,
        Sha384,
        Sha512,
    }

    /// A digest algorithm by its name, compared ignoring ASCII case as Web Crypto's algorithm
    /// normalization does.
    fn hash_named(name: &[u16]) -> Option<Hash> {
        let name: ::std::string::String = ::core::char::decode_utf16(name.iter().copied())
            .map(|c| c.unwrap_or(::core::char::REPLACEMENT_CHARACTER))
            .collect();
        [
            ("SHA-1", Hash::Sha1),
            ("SHA-256", Hash::Sha256),
            ("SHA-384", Hash::Sha384),
            ("SHA-512", Hash::Sha512),
        ]
        .into_iter()
        .find(|(known, _)| known.eq_ignore_ascii_case(&name))
        .map(|(_, hash)| hash)
    }

    fn unrecognized() -> Error {
        dom_exception("NotSupportedError", "Unrecognized algorithm name")
    }

    fn hash_bytes(hash: Hash, data: &[u8]) -> Vec<u8> {
        use ::sha2::Digest;
        match hash {
            Hash::Sha1 => ::sha1::Sha1::digest(data).to_vec(),
            Hash::Sha256 => ::sha2::Sha256::digest(data).to_vec(),
            Hash::Sha384 => ::sha2::Sha384::digest(data).to_vec(),
            Hash::Sha512 => ::sha2::Sha512::digest(data).to_vec(),
        }
    }

    /// Key usages, as the bits the compiler passes.
    pub const ENCRYPT: u32 = 1;
    pub const DECRYPT: u32 = 2;
    pub const SIGN: u32 = 4;
    pub const VERIFY: u32 = 8;
    pub const DERIVE_KEY: u32 = 16;
    pub const DERIVE_BITS: u32 = 32;
    pub const WRAP_KEY: u32 = 64;
    pub const UNWRAP_KEY: u32 = 128;

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum Algorithm {
        AesCbc,
        AesCtr,
        Hmac(Hash),
        Pbkdf2,
        Hkdf,
    }

    #[derive(Debug)]
    struct KeyData {
        algorithm: Algorithm,
        secret: Vec<u8>,
        extractable: bool,
        usages: u32,
    }

    /// A `CryptoKey`: a shared handle, compared by identity.
    #[derive(Clone, Debug)]
    pub struct CryptoKey(Arc<KeyData>);

    impl PartialEq for CryptoKey {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    pub fn key_type(_key: CryptoKey) -> Vec<u16> {
        "secret".encode_utf16().collect()
    }

    pub fn key_extractable(key: CryptoKey) -> bool {
        key.0.extractable
    }

    pub fn key_usages(key: CryptoKey) -> Vec<Vec<u16>> {
        let mut out = Vec::new();
        for (bit, name) in [
            (ENCRYPT, "encrypt"),
            (DECRYPT, "decrypt"),
            (SIGN, "sign"),
            (VERIFY, "verify"),
            (DERIVE_KEY, "deriveKey"),
            (DERIVE_BITS, "deriveBits"),
            (WRAP_KEY, "wrapKey"),
            (UNWRAP_KEY, "unwrapKey"),
        ] {
            if key.0.usages & bit != 0 {
                out.push(name.encode_utf16().collect());
            }
        }
        out
    }

    /// A promise rejected one job after it is made, as Node.js's checks after its first
    /// `await` reject.
    fn rejected_later<T: Clone + Send + 'static>(error: Error) -> Promise<T> {
        Promise::resolved(()).then(move |()| Err(error), Err)
    }

    /// `crypto.subtle.digest(algorithm, data)`.
    pub fn digest(_: Subtle, algorithm: &[u16], data: &[u8]) -> Promise<Vec<u8>> {
        match hash_named(algorithm) {
            Some(hash) => host_ready(Ok(hash_bytes(hash, data))),
            None => Promise::rejected(unrecognized()),
        }
    }

    fn secret_key(algorithm: Algorithm, secret: &[u8], extractable: bool, usages: u32) -> CryptoKey {
        CryptoKey(Arc::new(KeyData {
            algorithm,
            secret: secret.to_vec(),
            extractable,
            usages,
        }))
    }

    fn import_aes(algorithm: Algorithm, key: &[u8], extractable: bool, usages: u32) -> Promise<CryptoKey> {
        if usages & !(ENCRYPT | DECRYPT | WRAP_KEY | UNWRAP_KEY) != 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Unsupported key usage for an AES key",
            ));
        }
        if !matches!(key.len(), 16 | 24 | 32) {
            return Promise::rejected(dom_exception("DataError", "Invalid key length"));
        }
        if usages == 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Usages cannot be empty when importing a secret key.",
            ));
        }
        Promise::resolved(secret_key(algorithm, key, extractable, usages))
    }

    /// `crypto.subtle.importKey('raw', key, { name: 'AES-CBC' }, extractable, usages)`.
    pub fn import_aes_cbc(
        _: Subtle,
        key: &[u8],
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        import_aes(Algorithm::AesCbc, key, extractable, usages)
    }

    /// `crypto.subtle.importKey('raw', key, { name: 'AES-CTR' }, extractable, usages)`.
    pub fn import_aes_ctr(
        _: Subtle,
        key: &[u8],
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        import_aes(Algorithm::AesCtr, key, extractable, usages)
    }

    /// `crypto.subtle.importKey('raw', key, 'PBKDF2', extractable, usages)`.
    pub fn import_pbkdf2(
        _: Subtle,
        key: &[u8],
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        if extractable {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "PBKDF2 keys are not extractable",
            ));
        }
        if usages & !(DERIVE_KEY | DERIVE_BITS) != 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Unsupported key usage for a PBKDF2 key",
            ));
        }
        if usages == 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Usages cannot be empty when importing a secret key.",
            ));
        }
        Promise::resolved(secret_key(Algorithm::Pbkdf2, key, false, usages))
    }

    /// `crypto.subtle.importKey('raw', key, 'HKDF', extractable, usages)`.
    pub fn import_hkdf(
        _: Subtle,
        key: &[u8],
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        if extractable {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "HKDF keys are not extractable",
            ));
        }
        if usages & !(DERIVE_KEY | DERIVE_BITS) != 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Unsupported key usage for a HKDF key",
            ));
        }
        if usages == 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Usages cannot be empty when importing a secret key.",
            ));
        }
        Promise::resolved(secret_key(Algorithm::Hkdf, key, false, usages))
    }

    /// `crypto.subtle.importKey('raw', key, { name: 'HMAC', hash }, extractable, usages)`.
    pub fn import_hmac(
        _: Subtle,
        key: &[u8],
        hash: &[u16],
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        let Some(hash) = hash_named(hash) else {
            return Promise::rejected(unrecognized());
        };
        if usages & !(SIGN | VERIFY) != 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Unsupported key usage for HMAC key",
            ));
        }
        if key.is_empty() {
            return Promise::rejected(dom_exception(
                "DataError",
                "Zero-length key is not supported",
            ));
        }
        if usages == 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Usages cannot be empty when importing a secret key.",
            ));
        }
        Promise::resolved(secret_key(Algorithm::Hmac(hash), key, extractable, usages))
    }

    /// `crypto.subtle.exportKey('raw', key)`.
    pub fn export_key_raw(_: Subtle, key: CryptoKey) -> Promise<Vec<u8>> {
        if !key.0.extractable {
            return Promise::rejected(dom_exception(
                "InvalidAccessException",
                "key is not extractable",
            ));
        }
        if matches!(key.0.algorithm, Algorithm::Pbkdf2 | Algorithm::Hkdf) {
            return Promise::rejected(dom_exception(
                "NotSupportedError",
                "Unable to export a KDF key",
            ));
        }
        host_ready(Ok(key.0.secret.clone()))
    }

    fn operation_failed() -> Error {
        dom_exception(
            "OperationError",
            "The operation failed for an operation-specific reason",
        )
    }

    fn aes_cbc(
        key: CryptoKey,
        usage: u32,
        iv: &[u8],
        data: &[u8],
    ) -> Result<impl FnOnce() -> Result<Vec<u8>, Error>, Promise<Vec<u8>>> {
        if iv.len() != 16 {
            return Err(Promise::rejected(dom_exception(
                "OperationError",
                "algorithm.iv must contain exactly 16 bytes",
            )));
        }
        if key.0.algorithm != Algorithm::AesCbc || key.0.usages & usage == 0 {
            return Err(rejected_later(dom_exception(
                "InvalidAccessError",
                "The requested operation is not valid for the provided key",
            )));
        }
        let key = key.0;
        let iv: [u8; 16] = iv.try_into().expect("checked length");
        let data = data.to_vec();
        Ok(move || {
            use ::cbc::cipher::{BlockDecryptMut, BlockEncryptMut, KeyIvInit};
            use ::cbc::cipher::block_padding::Pkcs7;
            macro_rules! run {
                ($cipher:ty) => {
                    if usage == ENCRYPT {
                        Ok(::cbc::Encryptor::<$cipher>::new_from_slices(&key.secret, &iv)
                            .expect("checked key and IV lengths")
                            .encrypt_padded_vec_mut::<Pkcs7>(&data))
                    } else {
                        ::cbc::Decryptor::<$cipher>::new_from_slices(&key.secret, &iv)
                            .expect("checked key and IV lengths")
                            .decrypt_padded_vec_mut::<Pkcs7>(&data)
                            .map_err(|_| operation_failed())
                    }
                };
            }
            match key.secret.len() {
                16 => run!(::aes::Aes128),
                24 => run!(::aes::Aes192),
                _ => run!(::aes::Aes256),
            }
        })
    }

    /// `crypto.subtle.encrypt({ name: 'AES-CBC', iv }, key, data)`: PKCS #7 padded.
    pub fn encrypt_aes_cbc(
        _: Subtle,
        iv: &[u8],
        key: CryptoKey,
        data: &[u8],
    ) -> Promise<Vec<u8>> {
        match aes_cbc(key, ENCRYPT, iv, data) {
            Ok(run) => host_ready(run()),
            Err(rejected) => rejected,
        }
    }

    /// `crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, data)`: rejects unless the data is
    /// whole blocks ending in valid PKCS #7 padding.
    pub fn decrypt_aes_cbc(
        _: Subtle,
        iv: &[u8],
        key: CryptoKey,
        data: &[u8],
    ) -> Promise<Vec<u8>> {
        match aes_cbc(key, DECRYPT, iv, data) {
            Ok(run) => host_ready(run()),
            Err(rejected) => rejected,
        }
    }

    fn hmac(hash: Hash, secret: &[u8], data: &[u8]) -> Vec<u8> {
        use ::hmac::{Mac, SimpleHmac};
        macro_rules! run {
            ($digest:ty) => {{
                let mut mac = <SimpleHmac<$digest> as Mac>::new_from_slice(secret)
                    .expect("HMAC takes keys of any length");
                mac.update(data);
                mac.finalize().into_bytes().to_vec()
            }};
        }
        match hash {
            Hash::Sha1 => run!(::sha1::Sha1),
            Hash::Sha256 => run!(::sha2::Sha256),
            Hash::Sha384 => run!(::sha2::Sha384),
            Hash::Sha512 => run!(::sha2::Sha512),
        }
    }

    fn hmac_key(key: &CryptoKey, usage: u32, verb: &str) -> Result<Hash, Error> {
        match key.0.algorithm {
            Algorithm::Hmac(hash) if key.0.usages & usage != 0 => Ok(hash),
            _ => Err(dom_exception(
                "InvalidAccessError",
                &::std::format!("Unable to use this key to {verb}"),
            )),
        }
    }

    /// `crypto.subtle.sign('HMAC', key, data)`.
    pub fn sign_hmac(_: Subtle, key: CryptoKey, data: &[u8]) -> Promise<Vec<u8>> {
        match hmac_key(&key, SIGN, "sign") {
            Ok(hash) => host_ready(Ok(hmac(hash, &key.0.secret, data))),
            Err(error) => rejected_later(error),
        }
    }

    /// `crypto.subtle.verify('HMAC', key, signature, data)`: compared in constant time.
    pub fn verify_hmac(
        _: Subtle,
        key: CryptoKey,
        signature: &[u8],
        data: &[u8],
    ) -> Promise<bool> {
        match hmac_key(&key, VERIFY, "verify") {
            Ok(hash) => {
                let expected = hmac(hash, &key.0.secret, data);
                let same = expected.len() == signature.len()
                    && expected
                        .iter()
                        .zip(signature)
                        .fold(0_u8, |difference, (a, b)| difference | (a ^ b))
                        == 0;
                host_ready(Ok(same))
            }
            Err(error) => rejected_later(error),
        }
    }

    fn increment_counter(counter: &mut [u8; 16], bits: u32) {
        let full_bytes = (bits / 8) as usize;
        let rem_bits = bits % 8;
        let mut carry = 1u16;
        for i in 0..full_bytes {
            let idx = 15 - i;
            let sum = u16::from(counter[idx]) + carry;
            counter[idx] = (sum & 0xFF) as u8;
            carry = sum >> 8;
        }
        if rem_bits > 0 && full_bytes < 16 {
            let idx = 15 - full_bytes;
            let mask = ((1u16 << rem_bits) - 1) as u8;
            let low = counter[idx] & mask;
            let high = counter[idx] & !mask;
            let next = low.wrapping_add(carry as u8) & mask;
            counter[idx] = high | next;
        }
    }

    fn aes_ctr_run(
        key: CryptoKey,
        usage: u32,
        counter: &[u8],
        length: f64,
        data: &[u8],
    ) -> Promise<Vec<u8>> {
        if counter.len() != 16 {
            return Promise::rejected(dom_exception(
                "OperationError",
                "algorithm.counter must contain exactly 16 bytes",
            ));
        }
        if !length.is_finite() || length.fract() != 0.0 || !(1.0..=128.0).contains(&length) {
            return Promise::rejected(dom_exception(
                "OperationError",
                "AES-CTR algorithm.length must be between 1 and 128",
            ));
        }
        if key.0.algorithm != Algorithm::AesCtr || key.0.usages & usage == 0 {
            return rejected_later(dom_exception(
                "InvalidAccessError",
                "The requested operation is not valid for the provided key",
            ));
        }
        let bits = length as u32;
        let mut ctr: [u8; 16] = counter.try_into().expect("checked length");
        let mut out = data.to_vec();
        use ::aes::cipher::{BlockEncrypt, KeyInit};
        macro_rules! run_ctr {
            ($cipher:ty) => {{
                let cipher = <$cipher>::new_from_slice(&key.0.secret).expect("checked key length");
                for chunk in out.chunks_mut(16) {
                    let mut block = ::aes::Block::from(ctr);
                    cipher.encrypt_block(&mut block);
                    for (b, k) in chunk.iter_mut().zip(block.iter()) {
                        *b ^= *k;
                    }
                    increment_counter(&mut ctr, bits);
                }
            }};
        }
        match key.0.secret.len() {
            16 => run_ctr!(::aes::Aes128),
            24 => run_ctr!(::aes::Aes192),
            _ => run_ctr!(::aes::Aes256),
        }
        host_ready(Ok(out))
    }

    /// `crypto.subtle.encrypt({ name: 'AES-CTR', counter, length }, key, data)`.
    pub fn encrypt_aes_ctr(
        _: Subtle,
        counter: &[u8],
        length: f64,
        key: CryptoKey,
        data: &[u8],
    ) -> Promise<Vec<u8>> {
        aes_ctr_run(key, ENCRYPT, counter, length, data)
    }

    /// `crypto.subtle.decrypt({ name: 'AES-CTR', counter, length }, key, data)`.
    pub fn decrypt_aes_ctr(
        _: Subtle,
        counter: &[u8],
        length: f64,
        key: CryptoKey,
        data: &[u8],
    ) -> Promise<Vec<u8>> {
        aes_ctr_run(key, DECRYPT, counter, length, data)
    }

    fn hash_len(hash: Hash) -> usize {
        match hash {
            Hash::Sha1 => 20,
            Hash::Sha256 => 32,
            Hash::Sha384 => 48,
            Hash::Sha512 => 64,
        }
    }

    fn pbkdf2_bytes(hash: Hash, password: &[u8], salt: &[u8], iterations: u32, out_len: usize) -> Vec<u8> {
        let hlen = hash_len(hash);
        let blocks = out_len.div_ceil(hlen);
        let mut out = Vec::with_capacity(blocks * hlen);
        for block_idx in 1..=(blocks as u32) {
            let mut input = Vec::with_capacity(salt.len() + 4);
            input.extend_from_slice(salt);
            input.extend_from_slice(&block_idx.to_be_bytes());
            let mut u = hmac(hash, password, &input);
            let mut t = u.clone();
            for _ in 1..iterations {
                u = hmac(hash, password, &u);
                for (tb, ub) in t.iter_mut().zip(u.iter()) {
                    *tb ^= *ub;
                }
            }
            out.extend_from_slice(&t);
        }
        out.truncate(out_len);
        out
    }

    fn hkdf_bytes(hash: Hash, ikm: &[u8], salt: &[u8], info: &[u8], out_len: usize) -> Result<Vec<u8>, Error> {
        let hlen = hash_len(hash);
        if out_len > 255 * hlen {
            return Err(dom_exception(
                "OperationError",
                "The length provided for HKDF is too large",
            ));
        }
        let zeros = ::std::vec![0u8; hlen];
        let prk = hmac(hash, if salt.is_empty() { &zeros } else { salt }, ikm);
        let blocks = out_len.div_ceil(hlen);
        let mut out = Vec::with_capacity(blocks * hlen);
        let mut prev = Vec::new();
        for i in 1..=(blocks as u8) {
            let mut input = Vec::with_capacity(prev.len() + info.len() + 1);
            input.extend_from_slice(&prev);
            input.extend_from_slice(info);
            input.push(i);
            prev = hmac(hash, &prk, &input);
            out.extend_from_slice(&prev);
        }
        out.truncate(out_len);
        Ok(out)
    }

    fn check_kdf_length(bits: f64) -> Result<usize, Error> {
        if !bits.is_finite() || bits < 0.0 || bits.fract() != 0.0 || !(bits as u64).is_multiple_of(8) {
            return Err(dom_exception(
                "OperationError",
                "length must be a non-negative multiple of 8",
            ));
        }
        Ok((bits as usize) / 8)
    }

    /// `crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash }, baseKey, length)`.
    pub fn derive_bits_pbkdf2(
        _: Subtle,
        salt: &[u8],
        iterations: f64,
        hash: &[u16],
        key: CryptoKey,
        length: f64,
    ) -> Promise<Vec<u8>> {
        let Some(hash) = hash_named(hash) else {
            return Promise::rejected(unrecognized());
        };
        if !iterations.is_finite() || iterations < 1.0 || iterations.fract() != 0.0 {
            return Promise::rejected(dom_exception(
                "NotSupportedError",
                "iterations must be a positive integer",
            ));
        }
        let out_len = match check_kdf_length(length) {
            Ok(n) => n,
            Err(e) => return Promise::rejected(e),
        };
        if key.0.algorithm != Algorithm::Pbkdf2 || key.0.usages & DERIVE_BITS == 0 {
            return rejected_later(dom_exception(
                "InvalidAccessError",
                "The requested operation is not valid for the provided key",
            ));
        }
        host_ready(Ok(pbkdf2_bytes(hash, &key.0.secret, salt, iterations as u32, out_len)))
    }

    /// `crypto.subtle.deriveBits({ name: 'HKDF', hash, salt, info }, baseKey, length)`.
    pub fn derive_bits_hkdf(
        _: Subtle,
        hash: &[u16],
        salt: &[u8],
        info: &[u8],
        key: CryptoKey,
        length: f64,
    ) -> Promise<Vec<u8>> {
        let Some(hash) = hash_named(hash) else {
            return Promise::rejected(unrecognized());
        };
        let out_len = match check_kdf_length(length) {
            Ok(n) => n,
            Err(e) => return Promise::rejected(e),
        };
        if key.0.algorithm != Algorithm::Hkdf || key.0.usages & DERIVE_BITS == 0 {
            return rejected_later(dom_exception(
                "InvalidAccessError",
                "The requested operation is not valid for the provided key",
            ));
        }
        host_ready(hkdf_bytes(hash, &key.0.secret, salt, info, out_len))
    }

    /// `crypto.subtle.deriveKey({ name: 'PBKDF2', ... }, baseKey, { name: 'AES-CBC'|'AES-CTR', length }, extractable, usages)`.
    #[allow(clippy::too_many_arguments)]
    pub fn derive_key_pbkdf2_aes(
        _: Subtle,
        salt: &[u8],
        iterations: f64,
        hash: &[u16],
        key: CryptoKey,
        is_ctr: bool,
        length: f64,
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        let Some(hash) = hash_named(hash) else {
            return Promise::rejected(unrecognized());
        };
        if !iterations.is_finite() || iterations < 1.0 || iterations.fract() != 0.0 {
            return Promise::rejected(dom_exception("NotSupportedError", "iterations must be a positive integer"));
        }
        let out_len = match check_kdf_length(length) {
            Ok(n) if matches!(n, 16 | 24 | 32) => n,
            _ => return Promise::rejected(dom_exception("OperationError", "AES key length must be 128, 192, or 256 bits")),
        };
        if key.0.algorithm != Algorithm::Pbkdf2 || key.0.usages & DERIVE_KEY == 0 {
            return rejected_later(dom_exception("InvalidAccessError", "The requested operation is not valid for the provided key"));
        }
        let derived = pbkdf2_bytes(hash, &key.0.secret, salt, iterations as u32, out_len);
        import_aes(if is_ctr { Algorithm::AesCtr } else { Algorithm::AesCbc }, &derived, extractable, usages)
    }

    /// `crypto.subtle.deriveKey({ name: 'HKDF', ... }, baseKey, { name: 'AES-CBC'|'AES-CTR', length }, extractable, usages)`.
    #[allow(clippy::too_many_arguments)]
    pub fn derive_key_hkdf_aes(
        _: Subtle,
        hash: &[u16],
        salt: &[u8],
        info: &[u8],
        key: CryptoKey,
        is_ctr: bool,
        length: f64,
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        let Some(hash) = hash_named(hash) else {
            return Promise::rejected(unrecognized());
        };
        let out_len = match check_kdf_length(length) {
            Ok(n) if matches!(n, 16 | 24 | 32) => n,
            _ => return Promise::rejected(dom_exception("OperationError", "AES key length must be 128, 192, or 256 bits")),
        };
        if key.0.algorithm != Algorithm::Hkdf || key.0.usages & DERIVE_KEY == 0 {
            return rejected_later(dom_exception("InvalidAccessError", "The requested operation is not valid for the provided key"));
        }
        match hkdf_bytes(hash, &key.0.secret, salt, info, out_len) {
            Ok(derived) => import_aes(if is_ctr { Algorithm::AesCtr } else { Algorithm::AesCbc }, &derived, extractable, usages),
            Err(e) => Promise::rejected(e),
        }
    }
    // @end-helper

    // @helper host_subtle_gen
    /// `crypto.subtle.generateKey({ name: 'AES-CBC' | 'AES-CTR', length }, extractable, usages)`.
    pub fn generate_aes_key(
        _: Subtle,
        is_ctr: bool,
        length: f64,
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        if usages & !(ENCRYPT | DECRYPT | WRAP_KEY | UNWRAP_KEY) != 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Unsupported key usage for an AES key",
            ));
        }
        if usages == 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Usages cannot be empty when creating a key.",
            ));
        }
        let byte_len = match length {
            128.0 => 16,
            192.0 => 24,
            256.0 => 32,
            _ => {
                return Promise::rejected(dom_exception(
                    "OperationError",
                    "AES key length must be 128, 192, or 256 bits",
                ));
            }
        };
        let mut secret = ::std::vec![0u8; byte_len];
        ::getrandom::fill(&mut secret).expect("the operating system provides random bytes");
        let alg = if is_ctr { Algorithm::AesCtr } else { Algorithm::AesCbc };
        host_ready(Ok(secret_key(alg, &secret, extractable, usages)))
    }

    /// `crypto.subtle.generateKey({ name: 'HMAC', hash, length? }, extractable, usages)`.
    pub fn generate_hmac_key(
        _: Subtle,
        hash: &[u16],
        length: f64,
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        let Some(hash) = hash_named(hash) else {
            return Promise::rejected(unrecognized());
        };
        if usages & !(SIGN | VERIFY) != 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Unsupported key usage for HMAC key",
            ));
        }
        if usages == 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Usages cannot be empty when creating a key.",
            ));
        }
        let byte_len = if length == 0.0 {
            match hash {
                Hash::Sha1 | Hash::Sha256 => 64,
                Hash::Sha384 | Hash::Sha512 => 128,
            }
        } else if length.is_finite() && length > 0.0 && length.fract() == 0.0 {
            (length as usize).div_ceil(8)
        } else {
            return Promise::rejected(dom_exception(
                "OperationError",
                "HMAC key length must be a positive integer",
            ));
        };
        let mut secret = ::std::vec![0u8; byte_len];
        ::getrandom::fill(&mut secret).expect("the operating system provides random bytes");
        host_ready(Ok(secret_key(Algorithm::Hmac(hash), &secret, extractable, usages)))
    }
    // @end-helper
}
