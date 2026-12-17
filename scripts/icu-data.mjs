// Generates the ICU4X data of Intl.Collator and Intl.Segmenter (docs/language/strings.md):
//
// - native/src/host/icu_data.bin: every data payload a collator or segmenter can load, each
//   once. The emitter copies the ones a program uses into the generated module.
// - src/icu-data.mjs: for each collation locale and type, and for segmentation, the data
//   requests ICU4X makes and the payload that answers each, as the front end picks them.
//
// The data comes from icu4x-datagen 2.3.0 (CLDR 48.2, Unicode 17, ICU 78.1 export data: the
// release closest to Node.js 24.14.1's ICU 78.2, CLDR 48.0 and Unicode 17.0), with Han ordered
// by radical and stroke in the root collation as ICU4C does (`--collation-root-han unihan`).
// A recorder crate (target/icu-data) builds each collator and segmenter with ICU4X 2.4's code
// over that data, with locale fallback, and records each request and the payload that answered
// it: the generated program answers the same requests from a table, with no fallback of its own.
//
// Needs icu4x-datagen 2.3.0 (`cargo install icu4x-datagen --version =2.3.0`, on PATH or named
// by ICU4X_DATAGEN), network access for its first run (it caches the CLDR, ICU and Unicode
// sources in ICU4X_SOURCE_CACHE or the temporary folder), and Node.js 24.14.1:
//
//   node scripts/icu-data.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';

if (process.versions.node !== '24.14.1' || process.versions.icu !== '78.2') throw new Error('Use Node 24.14.1 (ICU 78.2)');

const cwd = 'target/icu-data';
const datagen = process.env.ICU4X_DATAGEN ?? 'icu4x-datagen';
if (!execFileSync(datagen, ['--version'], { encoding: 'utf8' }).includes('2.3.0')) throw new Error('Use icu4x-datagen 2.3.0');

// The markers ICU4X's collator and segmenters load, by the number the runtime knows them by
// (native/src/host/icu.rs, `MARKERS`), and the locale fallback data datagen's blob needs.
const MARKERS = ['CollationRootV1', 'CollationTailoringV1', 'CollationDiacriticsV1', 'CollationJamoV1',
  'CollationMetadataV1', 'CollationReorderingV1', 'CollationSpecialPrimariesV1', 'NormalizerNfdDataV1',
  'NormalizerNfdTablesV1', 'SegmenterBreakGraphemeClusterV1', 'SegmenterBreakSentenceV1', 'SegmenterBreakSentenceOverrideV1'];
mkdirSync(cwd + '/src', { recursive: true });
execFileSync(datagen, ['--format', 'blob', '--collation-root-han', 'unihan', '--include-collations', 'search-all',
  '--markers', ...MARKERS, 'LocaleLikelySubtagsLanguageV1', 'LocaleParentsV1', '--locales', 'full', '--overwrite',
  '--out', cwd + '/data.blob'], { stdio: ['ignore', 'ignore', 'inherit'] });

// CLDR's locales (from the CLDR JSON datagen downloaded), which Node.js resolves to the locales
// it has collation and segmentation for.
function cldrLocales() {
  const cache = process.env.ICU4X_SOURCE_CACHE ?? join(tmpdir(), 'icu4x-source-cache');
  const folder = join(cache, 'github.com/unicode-org/cldr-json/releases/download');
  const tag = readdirSync(folder).find(name => name.startsWith('48.'));
  const zip = readFileSync(join(folder, tag, `cldr-${tag}-json-full.zip`));
  const name = 'cldr-core/availableLocales.json';
  for (let at = zip.lastIndexOf(Buffer.from('PK\x05\x06')), entry = zip.readUInt32LE(at + 16); ;) {
    const length = zip.readUInt16LE(entry + 28);
    if (zip.toString('utf8', entry + 46, entry + 46 + length) === name) {
      const local = zip.readUInt32LE(entry + 42);
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + zip.readUInt32LE(entry + 20));
      return JSON.parse((zip.readUInt16LE(entry + 10) === 8 ? inflateRawSync(data) : data).toString('utf8')).availableLocales.full;
    }
    entry += 46 + length + zip.readUInt16LE(entry + 30) + zip.readUInt16LE(entry + 32);
  }
}
const available = cldrLocales();
// Collation types a program can name: search collations (`usage: 'search'`) and `emoji` fail
// at conversion (ICU4X orders Hangul jamo and emoji sequences differently there).
const UNSUPPORTED_COLLATIONS = new Set(['search', 'searchjl', 'emoji', 'standard']);
const collators = [];
for (const locale of new Set(available.map(tag => new Intl.Collator(tag).resolvedOptions().locale))) {
  const types = new Set(['', 'eor', ...new Intl.Locale(locale).getCollations()]);
  for (const type of types) if (!UNSUPPORTED_COLLATIONS.has(type)) collators.push({ kind: 'collator', locale, co: type || undefined });
}
// Sentence segmentation depends on the language: record every locale Node.js resolves CLDR's
// to, and a few more of the languages with their own rules.
const sentenceLocales = new Set(available.map(tag => new Intl.Segmenter(tag).resolvedOptions().locale));
for (const tag of ['el-GR', 'el-Grek', 'el-Grek-GR', 'el-polyton', 'el-u-ss-standard']) sentenceLocales.add(new Intl.Segmenter(tag).resolvedOptions().locale);
const segmenters = [{ kind: 'segmenter', granularity: 'grapheme', locale: 'und' },
  ...[...sentenceLocales].map(locale => ({ kind: 'segmenter', granularity: 'sentence', locale }))];

writeFileSync(cwd + '/Cargo.toml', `[package]
name = "icu-data"
version = "0.0.0"
edition = "2024"
publish = false
[workspace]
[dependencies]
icu_collator = { version = "=2.4.1", default-features = false, features = ["serde"] }
icu_segmenter = { version = "=2.4.0", default-features = false, features = ["serde"] }
icu_normalizer = { version = "=2.4.0", default-features = false, features = ["serde"] }
icu_provider = { version = "=2.4.0", features = ["serde", "deserialize_postcard_1", "alloc"] }
icu_provider_blob = { version = "=2.4.0", features = ["alloc"] }
icu_provider_adapters = { version = "=2.4.0", default-features = false }
icu_locale_fallback = { version = "=2.4.0", default-features = false, features = ["serde"] }
icu_locale_core = "=2.4.0"
serde_json = "1"
`);
writeFileSync(cwd + '/src/main.rs', `use icu_collator::preferences::CollationType;
use icu_collator::{Collator, CollatorPreferences, options::CollatorOptions};
use icu_locale_core::{Locale, extensions::unicode::Value as UnicodeValue};
use icu_provider::prelude::*;
use icu_segmenter::{GraphemeClusterSegmenter, SentenceSegmenter, options::SentenceBreakOptions};
use serde_json::{Value, json};
use std::cell::RefCell;
use std::io::Read;

fn markers() -> Vec<[u8; 4]> {
    use icu_collator::provider::*;
    use icu_normalizer::provider::*;
    use icu_segmenter::provider::*;
    let mut list = Vec::new();
    macro_rules! add { ($($t:ident),*) => { $( list.push($t::INFO.id.hashed().to_bytes()); )* } }
    add!(${MARKERS.join(', ')});
    list
}

/// The data under the fallback: remembers the payload of its last load.
struct Source<P> { provider: P, last: RefCell<Option<Vec<u8>>> }
impl<P: DynamicDataProvider<BufferMarker>> DynamicDataProvider<BufferMarker> for Source<P> {
    fn load_data(&self, marker: DataMarkerInfo, req: DataRequest) -> Result<DataResponse<BufferMarker>, DataError> {
        let response = self.provider.load_data(marker, req);
        if let Ok(response) = &response { *self.last.borrow_mut() = Some(response.payload.get().to_vec()); }
        response
    }
}
/// The provider ICU4X loads from: records each request and the payload that answered it.
struct Recorder<'a, P> { provider: P, source: &'a RefCell<Option<Vec<u8>>>, log: RefCell<Vec<Value>>, markers: Vec<[u8; 4]>, payloads: &'a RefCell<Vec<Vec<u8>>> }
impl<P: DynamicDataProvider<BufferMarker>> DynamicDataProvider<BufferMarker> for Recorder<'_, P> {
    fn load_data(&self, marker: DataMarkerInfo, req: DataRequest) -> Result<DataResponse<BufferMarker>, DataError> {
        *self.source.borrow_mut() = None;
        let response = self.provider.load_data(marker, req);
        let index = self.markers.iter().position(|m| *m == marker.id.hashed().to_bytes()).expect("a known marker");
        let found = match &response {
            Ok(_) => {
                let bytes = self.source.borrow().clone().expect("a payload");
                let mut payloads = self.payloads.borrow_mut();
                let at = payloads.iter().position(|p| *p == bytes).unwrap_or_else(|| { payloads.push(bytes); payloads.len() - 1 });
                json!(at)
            }
            Err(error) => {
                assert_eq!(error.kind, DataErrorKind::IdentifierNotFound, "{error}");
                Value::Null
            }
        };
        self.log.borrow_mut().push(json!([index, req.id.locale.to_string(), req.id.marker_attributes.as_str(), found]));
        response
    }
}

fn main() {
    let mut input = String::new();
    std::io::stdin().read_to_string(&mut input).unwrap();
    let jobs: Vec<Value> = serde_json::from_str(&input).unwrap();
    let blob: &'static [u8] = Box::leak(std::fs::read("data.blob").unwrap().into_boxed_slice());
    let blob = icu_provider_blob::BlobDataProvider::try_new_from_static_blob(blob).unwrap();
    let fallbacker = icu_locale_fallback::LocaleFallbacker::try_new_unstable(&blob.as_deserializing()).unwrap();
    let source = Source { provider: blob, last: RefCell::new(None) };
    let provider = icu_provider_adapters::fallback::LocaleFallbackProvider::new(&source, fallbacker);
    let payloads = RefCell::new(Vec::new());
    let mut out = Vec::new();
    for job in jobs {
        let recorder = Recorder { provider: &provider, source: &source.last, log: RefCell::new(Vec::new()), markers: markers(), payloads: &payloads };
        let locale: Locale = job["locale"].as_str().unwrap().parse().unwrap();
        if job["kind"] == "collator" {
            let mut prefs = CollatorPreferences::from(&locale);
            if let Some(co) = job["co"].as_str() {
                prefs.collation_type = Some(CollationType::try_from(&UnicodeValue::try_from_str(co).unwrap()).unwrap());
            }
            Collator::try_new_with_buffer_provider(&recorder, prefs, CollatorOptions::default()).unwrap();
        } else if job["granularity"] == "grapheme" {
            GraphemeClusterSegmenter::try_new_with_buffer_provider(&recorder).unwrap();
        } else {
            let mut options = SentenceBreakOptions::default();
            options.content_locale = Some(&locale.id);
            SentenceSegmenter::try_new_with_buffer_provider(&recorder, options).unwrap();
        }
        out.push(Value::Array(recorder.log.into_inner()));
    }
    let payloads: Vec<String> = payloads.into_inner().iter().map(|p| p.iter().map(|b| format!("{b:02x}")).collect()).collect();
    println!("{}", json!({ "payloads": payloads, "jobs": out }));
}
`);
const jobs = [...collators, ...segmenters];
const recorded = JSON.parse(execFileSync('cargo', ['run', '--quiet', '--release'], { cwd, input: JSON.stringify(jobs),
  encoding: 'utf8', maxBuffer: 1 << 30 }));

// A request list as the runtime reads it: `marker,locale,attributes,payload` joined by `;`, the
// requests no data answers left out (the runtime answers those as missing).
const requests = log => log.filter(([, , , payload]) => payload !== null).map(entry => entry.join(',')).join(';');
const collation = {};
collators.forEach(({ locale, co }, index) => {
  (collation[locale] ??= {})[co ?? ''] = requests(recorded.jobs[index]);
});
const grapheme = requests(recorded.jobs[collators.length]);
// Sentence segmentation loads the rules (the same for every locale) and its language's
// tailoring, if it has one: `*` answers the tailoring request of any locale of that language.
const sentenceBase = new Set();
const sentence = {};
segmenters.slice(1).forEach(({ locale }, index) => {
  const log = recorded.jobs[collators.length + 1 + index];
  const [rules, tailoring, ...more] = log;
  if (rules[0] !== MARKERS.indexOf('SegmenterBreakSentenceV1') || tailoring?.[0] !== MARKERS.indexOf('SegmenterBreakSentenceOverrideV1') || more.length) {
    throw new Error('Unexpected sentence data requests for ' + locale);
  }
  sentenceBase.add(requests([rules]));
  if (tailoring[3] === null) return;
  const language = new Intl.Locale(locale).language;
  if (sentence[language] !== undefined && sentence[language] !== tailoring[3]) throw new Error('Sentence tailorings differ within ' + language);
  sentence[language] = tailoring[3];
});
// Every locale of a language with a tailoring loaded it.
for (const locale of sentenceLocales) {
  if (sentence[new Intl.Locale(locale).language] !== undefined
      && recorded.jobs[collators.length + 1 + [...sentenceLocales].indexOf(locale)][1][3] === null) {
    throw new Error('No sentence tailoring for ' + locale);
  }
}
if (sentenceBase.size !== 1) throw new Error('Sentence rules differ between locales');

const payloads = recorded.payloads.map(hex => Buffer.from(hex, 'hex'));
const header = Buffer.alloc(4 + 4 * payloads.length);
header.writeUInt32LE(payloads.length, 0);
let end = 0;
payloads.forEach((payload, index) => header.writeUInt32LE(end += payload.length, 4 + 4 * index));
writeFileSync('native/src/host/icu_data.bin', Buffer.concat([header, ...payloads]));

const object = value => JSON.stringify(value, null, 1).replace(/\n\s*/gu, ' ');
writeFileSync('src/icu-data.mjs', `// Generated by scripts/icu-data.mjs from icu4x-datagen 2.3.0 (CLDR 48.2, Unicode 17) for ICU4X 2.4.
// The data requests of ICU4X's collator and segmenters, each as \`marker,locale,attributes,payload\`
// joined by \`;\`: the marker by its index in MARKERS, the payload by its index in
// native/src/host/icu_data.bin. Requests no data answers are left out.

export const MARKERS = ${object(MARKERS)};
// The size of each payload, in bytes.
export const PAYLOAD_SIZES = ${object(payloads.map(payload => payload.length))};
// By locale (as Intl.Collator resolves it, without Unicode extensions), then collation type
// ('' for the locale's default).
export const COLLATION = {
${Object.entries(collation).map(([locale, types]) => `  ${JSON.stringify(locale)}: ${object(types)},`).join('\n')}
};
export const GRAPHEME = ${JSON.stringify(grapheme)};
// Sentence rules, and the tailoring payload of the languages that have one (requested for any
// locale of the language).
export const SENTENCE = ${JSON.stringify([...sentenceBase][0])};
export const SENTENCE_TAILORING = ${object(sentence)};
`);
console.log(`${payloads.length} payloads, ${payloads.reduce((sum, payload) => sum + payload.length, 0)} bytes`);
