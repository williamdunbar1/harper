use std::collections::{BTreeMap, BTreeSet};

use fst::{Automaton, IntoStreamer, Map, Streamer};

use crate::linters::Lint;
use crate::meta::WordMeta;
use crate::tokenizer::{Token, TokenKind};

fn utf8_char_width(first_byte: u8) -> usize {
    match first_byte {
        0x00..=0x7F => 1,
        0xC2..=0xDF => 2,
        0xE0..=0xEF => 3,
        0xF0..=0xF4 => 4,
        _ => 0,
    }
}

#[derive(Clone, Copy, Debug)]
struct Utf8StreamDecoder {
    buf: [u8; 4],
    len: u8,
    invalid: bool,
}

impl Utf8StreamDecoder {
    const fn new() -> Self {
        Self {
            buf: [0; 4],
            len: 0,
            invalid: false,
        }
    }

    fn push(&mut self, byte: u8) -> Option<char> {
        if self.invalid {
            return None;
        }
        let idx = self.len as usize;
        if idx >= 4 {
            self.invalid = true;
            return None;
        }
        self.buf[idx] = byte;
        self.len += 1;

        let expected_len = utf8_char_width(self.buf[0]);
        if expected_len == 0 {
            self.invalid = true;
            return None;
        }

        if (self.len as usize) == expected_len {
            match std::str::from_utf8(&self.buf[..expected_len]) {
                Ok(s) => {
                    self.len = 0;
                    if let Some(ch) = s.chars().next() {
                        return Some(ch);
                    }
                    self.invalid = true;
                }
                Err(_) => {
                    self.invalid = true;
                }
            }
        }
        None
    }

    fn is_ready(&self) -> bool {
        !self.invalid && self.len == 0
    }
}

#[derive(Clone, Debug)]
pub(crate) struct FoldState {
    pos: usize,
    utf8: Utf8StreamDecoder,
}

/// Autômato FST que compara palavras ignorando diacríticos (acentos, til, cedilha).
pub(crate) struct Utf8DiacriticFoldAutomaton {
    folded_query: Vec<char>,
    prefix: bool,
}

impl Utf8DiacriticFoldAutomaton {
    fn new(folded_query: &str) -> Self {
        Self {
            folded_query: folded_query.chars().collect(),
            prefix: false,
        }
    }

    pub(crate) fn new_prefix(folded_query: &str) -> Self {
        Self {
            folded_query: folded_query.chars().collect(),
            prefix: true,
        }
    }
}

impl Automaton for Utf8DiacriticFoldAutomaton {
    type State = FoldState;

    fn start(&self) -> Self::State {
        FoldState {
            pos: 0,
            utf8: Utf8StreamDecoder::new(),
        }
    }

    fn is_match(&self, state: &Self::State) -> bool {
        state.utf8.is_ready() && state.pos == self.folded_query.len()
    }

    fn can_match(&self, state: &Self::State) -> bool {
        !state.utf8.invalid && (self.prefix || state.pos <= self.folded_query.len())
    }

    fn accept(&self, state: &Self::State, byte: u8) -> Self::State {
        if state.utf8.invalid {
            return state.clone();
        }
        if self.prefix && state.pos == self.folded_query.len() {
            return state.clone();
        }
        let mut next = state.clone();
        if let Some(raw_ch) = next.utf8.push(byte) {
            if next.pos < self.folded_query.len() && fold_char(raw_ch) == self.folded_query[next.pos] {
                next.pos += 1;
            } else {
                next.utf8.invalid = true;
            }
        }
        next
    }
}

#[derive(Clone, Debug)]
pub(crate) struct DamerauState {
    prev_prev_row: Vec<usize>,
    prev_row: Vec<usize>,
    prev_char: Option<char>,
    utf8: Utf8StreamDecoder,
}

/// Autômato Damerau-Levenshtein (OSA) sobre caracteres UTF-8 normalizados sem diacríticos.
pub(crate) struct Utf8DamerauLevenshtein {
    folded_query: Vec<char>,
    max_dist: usize,
}

impl Utf8DamerauLevenshtein {
    pub(crate) fn new(folded_query: &str, max_dist: usize) -> Self {
        Self {
            folded_query: folded_query.chars().collect(),
            max_dist,
        }
    }

    fn step_row(
        &self,
        prev_prev: &[usize],
        prev: &[usize],
        prev_ch: Option<char>,
        raw_ch: char,
    ) -> (Vec<usize>, char) {
        let ch = fold_char(raw_ch);
        let mut next = vec![0; self.folded_query.len() + 1];
        next[0] = prev[0] + 1;
        for (j, &qch) in self.folded_query.iter().enumerate() {
            let cost = usize::from(ch != qch);
            let mut best = (prev[j + 1] + 1)
                .min(next[j] + 1)
                .min(prev[j] + cost);
            if j > 0 && prev_ch == Some(qch) && ch == self.folded_query[j - 1] {
                best = best.min(prev_prev[j - 1] + 1);
            }
            next[j + 1] = best;
        }
        (next, ch)
    }
}

impl Automaton for Utf8DamerauLevenshtein {
    type State = DamerauState;

    fn start(&self) -> Self::State {
        let len = self.folded_query.len();
        DamerauState {
            prev_prev_row: vec![self.max_dist + 2; len + 1],
            prev_row: (0..=len).collect(),
            prev_char: None,
            utf8: Utf8StreamDecoder::new(),
        }
    }

    fn is_match(&self, state: &Self::State) -> bool {
        state.utf8.is_ready()
            && state.prev_row.last().copied().unwrap_or(usize::MAX) <= self.max_dist
    }

    fn can_match(&self, state: &Self::State) -> bool {
        !state.utf8.invalid
            && state.prev_row.iter().copied().min().unwrap_or(usize::MAX) <= self.max_dist
    }

    fn accept(&self, state: &Self::State, byte: u8) -> Self::State {
        if state.utf8.invalid {
            return state.clone();
        }
        let mut next = state.clone();
        if let Some(raw_ch) = next.utf8.push(byte) {
            let (new_row, ch) =
                self.step_row(&next.prev_prev_row, &next.prev_row, next.prev_char, raw_ch);
            next.prev_prev_row = std::mem::replace(&mut next.prev_row, new_row);
            next.prev_char = Some(ch);
        }
        next
    }
}

pub fn capitalize_first(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        None => String::new(),
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
    }
}

pub(crate) fn fold_char(c: char) -> char {
    match c {
        'á' | 'à' | 'â' | 'ã' | 'ä' => 'a',
        'é' | 'è' | 'ê' | 'ë' | 'ẽ' => 'e',
        'í' | 'ì' | 'î' | 'ï' | 'ĩ' => 'i',
        'ó' | 'ò' | 'ô' | 'õ' | 'ö' => 'o',
        'ú' | 'ù' | 'û' | 'ü' | 'ũ' => 'u',
        'ç' => 'c',
        'ñ' => 'n',
        other => other,
    }
}

fn fold_diacritics(s: &str) -> String {
    s.chars().map(fold_char).collect()
}

fn match_casing(original: &str, suggestion: &str, force_capitalize: bool) -> String {
    if original.chars().count() > 1 && original.chars().all(|c| !c.is_lowercase()) {
        return suggestion.to_uppercase();
    }
    if force_capitalize || original.chars().next().is_some_and(|c| c.is_uppercase()) {
        return capitalize_first(suggestion);
    }
    suggestion.to_string()
}

const ENCLITICS: &[&str] = &[
    "me", "te", "se", "o", "a", "os", "as", "lo", "la", "los", "las", "no", "na", "nos", "nas",
    "lhe", "lhes", "vos",
];

const MESOCLITIC_ENDINGS: &[&str] = &[
    "ei", "ás", "á", "emos", "eis", "ão", "ia", "ias", "íamos", "íeis", "iam",
];

const COMMON_PREFIXES: &[&str] = &[
    "ex", "pre", "pré", "pos", "pós", "pro", "pró", "sub", "re", "co", "bi", "tri", "anti",
    "auto", "mini", "semi", "super", "hiper", "inter", "intra", "extra", "infra", "ultra",
    "micro", "macro", "multi", "neo", "vice", "recém", "arqui", "proto", "pseudo", "supra",
    "hipo", "pan", "circum", "soto", "grão", "grã",
];

fn is_valid_lo_stem(stem: &str, dict: &Map<Vec<u8>>) -> bool {
    if matches!(stem, "fá" | "fê" | "trá" | "di" | "ei") {
        return true;
    }
    if let Some(base) = stem.strip_suffix('á') {
        let inf = format!("{base}ar");
        if dict.contains_key(inf.as_bytes()) {
            return true;
        }
    } else if let Some(base) = stem.strip_suffix('ê') {
        let inf = format!("{base}er");
        if dict.contains_key(inf.as_bytes()) {
            return true;
        }
    } else if let Some(base) = stem.strip_suffix('ô') {
        let inf_plain = format!("{base}or");
        let inf_accent = format!("{base}ôr");
        if dict.contains_key(inf_plain.as_bytes()) || dict.contains_key(inf_accent.as_bytes()) {
            return true;
        }
    } else if let Some(base) = stem.strip_suffix('í') {
        let inf = format!("{base}ir");
        if dict.contains_key(inf.as_bytes()) {
            return true;
        }
    } else if let Some(base) = stem.strip_suffix('i') {
        let inf = format!("{base}ir");
        if dict.contains_key(inf.as_bytes()) {
            return true;
        }
    }
    if stem.ends_with("mo") {
        let mos = format!("{stem}s");
        if dict.contains_key(mos.as_bytes()) {
            return true;
        }
    }
    false
}

fn is_known_word(lower: &str, dict: &Map<Vec<u8>>) -> bool {
    if dict.contains_key(lower.as_bytes()) {
        return true;
    }
    if lower.contains('-') {
        let parts: Vec<&str> = lower.split('-').collect();
        if parts.len() >= 2 && !parts.iter().any(|p| p.is_empty()) {
            if parts.len() == 2 {
                if matches!(parts[1], "lo" | "la" | "los" | "las") {
                    if is_valid_lo_stem(parts[0], dict) {
                        return true;
                    }
                    // Evita aceitar formas sem acento obrigatório como "faze-lo" ou "torna-lo"
                    return false;
                }
                if parts[1] == "nos" && parts[0].ends_with("mo") {
                    let mos = format!("{}s", parts[0]);
                    if dict.contains_key(mos.as_bytes()) {
                        return true;
                    }
                }
            }
            // Mesóclise: ex. dir-se-ia, far-se-á, dar-te-ei, tornar-se-á, fazê-lo-ei
            if parts.len() == 3
                && ENCLITICS.contains(&parts[1])
                && MESOCLITIC_ENDINGS.contains(&parts[2])
            {
                let stem = parts[0];
                let valid_meso_stem = if matches!(parts[1], "lo" | "la" | "los" | "las") {
                    is_valid_lo_stem(stem, dict)
                } else {
                    matches!(stem, "dir" | "far" | "trar")
                        || (stem.ends_with('r') && dict.contains_key(stem.as_bytes()))
                };
                if valid_meso_stem {
                    return true;
                }
            }
            let all_recognized = parts.iter().all(|p| {
                dict.contains_key(p.as_bytes())
                    || ENCLITICS.contains(p)
                    || COMMON_PREFIXES.contains(p)
            });
            let has_dict_word = parts.iter().any(|p| dict.contains_key(p.as_bytes()));
            if all_recognized && has_dict_word {
                return true;
            }
        }
    }
    false
}

fn damerau_levenshtein_distance(a: &str, b: &str) -> usize {
    let a_chars: Vec<char> = a.chars().collect();
    let b_chars: Vec<char> = b.chars().collect();
    let m = a_chars.len();
    let n = b_chars.len();
    if m == 0 {
        return n;
    }
    if n == 0 {
        return m;
    }

    let mut prev_prev = vec![0usize; n + 1];
    let mut prev: Vec<usize> = (0..=n).collect();
    let mut curr = vec![0usize; n + 1];

    for i in 1..=m {
        curr[0] = i;
        for j in 1..=n {
            let cost = usize::from(a_chars[i - 1] != b_chars[j - 1]);
            let mut best = (prev[j] + 1).min(curr[j - 1] + 1).min(prev[j - 1] + cost);
            if i > 1 && j > 1 && a_chars[i - 1] == b_chars[j - 2] && a_chars[i - 2] == b_chars[j - 1]
            {
                best = best.min(prev_prev[j - 2] + 1);
            }
            curr[j] = best;
        }
        prev_prev.copy_from_slice(&prev);
        prev.copy_from_slice(&curr);
    }
    prev[n]
}

fn qwerty_pos(c: char) -> Option<(i32, i32)> {
    const ROWS: &[&[char]] = &[
        &['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
        &['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', 'ç'],
        &['z', 'x', 'c', 'v', 'b', 'n', 'm'],
    ];
    for (y, row) in ROWS.iter().enumerate() {
        if let Some(x) = row.iter().position(|&k| k == c) {
            return Some((x as i32, y as i32));
        }
    }
    None
}

fn is_qwerty_adjacent(a: char, b: char) -> bool {
    if let (Some((ax, ay)), Some((bx, by))) = (qwerty_pos(a), qwerty_pos(b)) {
        (ax - bx).abs() <= 1 && (ay - by).abs() <= 1 && (ax != bx || ay != by)
    } else {
        false
    }
}

fn is_ptbr_consonant_confusion(a: char, b: char) -> bool {
    matches!(
        (a, b),
        ('g', 'j')
            | ('j', 'g')
            | ('s', 'z')
            | ('z', 's')
            | ('s', 'c')
            | ('c', 's')
            | ('c', 'z')
            | ('z', 'c')
            | ('m', 'n')
            | ('n', 'm')
            | ('u', 'l')
            | ('l', 'u')
            | ('x', 's')
            | ('s', 'x')
    )
}

fn is_ptbr_vowel_confusion(a: char, b: char) -> bool {
    matches!((a, b), ('e', 'i') | ('i', 'e') | ('o', 'u') | ('u', 'o'))
}

/// Custo ponderado de erro de digitação (em centésimos de edição; edição comum = 100).
fn weighted_typo_cost(a: &str, b: &str) -> usize {
    let ac: Vec<char> = a.chars().collect();
    let bc: Vec<char> = b.chars().collect();
    let m = ac.len();
    let n = bc.len();
    if m == 0 {
        return n * 100;
    }
    if n == 0 {
        return m * 100;
    }

    let mut dp = vec![vec![0usize; n + 1]; m + 1];
    for i in 1..=m {
        let del_cost = if i == 1 && ac[0] == 'h' {
            45
        } else if i >= 2 && ac[i - 1] == ac[i - 2] {
            40
        } else {
            100
        };
        dp[i][0] = dp[i - 1][0] + del_cost;
    }
    for j in 1..=n {
        let ins_cost = if j == 1 && bc[0] == 'h' {
            45
        } else if j >= 2 && bc[j - 1] == bc[j - 2] {
            40
        } else {
            100
        };
        dp[0][j] = dp[0][j - 1] + ins_cost;
    }

    for i in 1..=m {
        for j in 1..=n {
            let ca = ac[i - 1];
            let cb = bc[j - 1];
            let subst_cost = if ca == cb {
                0
            } else if is_ptbr_consonant_confusion(ca, cb) {
                45
            } else if is_ptbr_vowel_confusion(ca, cb) {
                60
            } else if is_qwerty_adjacent(ca, cb) {
                75
            } else {
                100
            };

            let del_cost = if i == 1 && j == 1 && ca == 'h' {
                45
            } else if i >= 2 && ca == ac[i - 2] {
                40
            } else if (ca == 'c'
                && i >= 2
                && ac[i - 2] == 'x'
                && matches!(ac.get(i).copied(), Some('e' | 'i')))
                || (ca == 's'
                    && matches!(ac.get(i).copied(), Some('c'))
                    && matches!(ac.get(i + 1).copied(), Some('e' | 'i')))
            {
                45
            } else {
                100
            };
            let ins_cost = if i == 1 && j == 1 && cb == 'h' {
                45
            } else if j >= 2 && cb == bc[j - 2] {
                40
            } else if (cb == 'c'
                && j >= 2
                && bc[j - 2] == 'x'
                && matches!(bc.get(j).copied(), Some('e' | 'i')))
                || (cb == 's'
                    && matches!(bc.get(j).copied(), Some('c'))
                    && matches!(bc.get(j + 1).copied(), Some('e' | 'i')))
            {
                45
            } else {
                100
            };

            let mut best = (dp[i - 1][j] + del_cost)
                .min(dp[i][j - 1] + ins_cost)
                .min(dp[i - 1][j - 1] + subst_cost);

            if i > 1 && j > 1 && ca == bc[j - 2] && ac[i - 2] == cb {
                best = best.min(dp[i - 2][j - 2] + 35);
            }
            dp[i][j] = best;
        }
    }

    dp[m][n]
}

/// Gera uma chave fonética aproximada para português brasileiro preservando 'ç' e 'ã' em "ão" antes do fold.
fn ptbr_phonetic_key(word: &str) -> String {
    let mut s = String::with_capacity(word.len());
    let w_chars: Vec<char> = word.chars().collect();
    let mut k = 0usize;
    while k < w_chars.len() {
        if w_chars[k] == 'ã' && w_chars.get(k + 1) == Some(&'o') {
            s.push_str("an");
            k += 2;
            continue;
        }
        let ch = w_chars[k];
        s.push(if ch == 'ç' { 's' } else { fold_char(ch) });
        k += 1;
    }

    if s.starts_with('h') && s.len() > 1 {
        s.remove(0);
    }

    s = s
        .replace("xce", "se")
        .replace("xci", "si")
        .replace("sce", "se")
        .replace("sci", "si")
        .replace("ch", "x")
        .replace("ge", "je")
        .replace("gi", "ji")
        .replace("que", "ke")
        .replace("qui", "ki")
        .replace("qu", "k");

    if let Some(stem) = s.strip_suffix("am") {
        s = format!("{stem}an");
    }

    let chars: Vec<char> = s.chars().collect();
    let mut out = String::with_capacity(chars.len());
    for (idx, &ch) in chars.iter().enumerate() {
        let next = chars.get(idx + 1).copied();
        let mapped = match ch {
            'c' => {
                if matches!(next, Some('e' | 'i')) {
                    's'
                } else {
                    'k'
                }
            }
            'z' => 's',
            'm' => {
                if next.is_none() || matches!(next, Some('p' | 'b')) {
                    'n'
                } else {
                    'm'
                }
            }
            'l' => {
                let is_coda = match next {
                    None => true,
                    Some(n) => !matches!(n, 'a' | 'e' | 'i' | 'o' | 'u' | 'h'),
                };
                if is_coda { 'u' } else { 'l' }
            }
            other => other,
        };
        if out.chars().last() != Some(mapped) {
            out.push(mapped);
        }
    }
    out
}

fn query_diacritic_fold(
    folded_query: &str,
    allow_hyphen: bool,
    dict: &Map<Vec<u8>>,
) -> Vec<(String, u64)> {
    let aut = Utf8DiacriticFoldAutomaton::new(folded_query);
    let mut stream = dict.search(aut).into_stream();
    let mut found = Vec::new();
    while let Some((key, val)) = stream.next() {
        if let Ok(word) = std::str::from_utf8(key) {
            if allow_hyphen || !word.contains('-') {
                found.push((word.to_string(), val));
                if found.len() >= 64 {
                    break;
                }
            }
        }
    }
    found
}

fn query_candidates(folded_query: &str, max_dist: usize, dict: &Map<Vec<u8>>) -> Vec<(String, u64)> {
    let aut = Utf8DamerauLevenshtein::new(folded_query, max_dist);
    let mut stream = dict.search(aut).into_stream();

    let (limit_same, limit_other) = if max_dist <= 1 { (400, 400) } else { (250, 150) };
    let first_char = folded_query.chars().next();
    let mut same_first = Vec::new();
    let mut others = Vec::new();

    while let Some((key, val)) = stream.next() {
        if let Ok(word) = std::str::from_utf8(key) {
            if !word.contains('-') {
                if word.chars().next().map(fold_char) == first_char {
                    if same_first.len() < limit_same {
                        same_first.push((word.to_string(), val));
                    }
                } else if others.len() < limit_other {
                    others.push((word.to_string(), val));
                }
                if same_first.len() >= limit_same && others.len() >= limit_other {
                    break;
                }
            }
        }
    }

    same_first.extend(others);
    same_first
}

fn collapse_runs(s: &str, max_normal: usize, max_rs: usize) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev: Option<char> = None;
    let mut count = 0usize;
    for ch in s.chars() {
        if Some(ch) == prev {
            count += 1;
        } else {
            prev = Some(ch);
            count = 1;
        }
        let cap = if matches!(fold_char(ch), 'r' | 's') {
            max_rs
        } else {
            max_normal
        };
        if count <= cap {
            out.push(ch);
        }
    }
    out
}

fn has_repeated_chars(s: &str) -> bool {
    let mut prev: Option<char> = None;
    for ch in s.chars() {
        if Some(ch) == prev {
            return true;
        }
        prev = Some(ch);
    }
    false
}

fn lookup_exact_or_folded(variant: &str, dict: &Map<Vec<u8>>, out: &mut Vec<(String, u64)>) {
    let folded = fold_diacritics(variant);
    if let Some(fixed) = common_accent_fix(&folded) {
        if let Some(val) = dict.get(fixed.as_bytes()) {
            out.push((fixed.to_string(), val));
        }
    }
    out.extend(query_diacritic_fold(&folded, false, dict));
}

fn collapse_repeated_variants(lower: &str, dict: &Map<Vec<u8>>) -> Vec<(String, u64)> {
    if !has_repeated_chars(lower) {
        return Vec::new();
    }
    let variants = [
        collapse_runs(lower, 2, 2),
        collapse_runs(lower, 1, 2),
        collapse_runs(lower, 1, 1),
    ];
    let mut seen = BTreeSet::new();
    let mut found = Vec::new();
    for v in variants {
        if v != lower && seen.insert(v.clone()) {
            lookup_exact_or_folded(&v, dict, &mut found);
        }
    }
    found
}

fn push_replacements(base: &str, from: &str, to: &str, probes: &mut BTreeSet<String>) {
    for (idx, _) in base.match_indices(from) {
        let mut s = String::with_capacity(base.len() + to.len());
        s.push_str(&base[..idx]);
        s.push_str(to);
        s.push_str(&base[idx + from.len()..]);
        probes.insert(s);
    }
    let replaced_all = base.replace(from, to);
    if replaced_all != base {
        probes.insert(replaced_all);
    }
}

fn generate_phonetic_probes(folded: &str) -> Vec<String> {
    let mut bases = vec![folded.to_string()];
    let nasal_norm = folded.replace("np", "mp").replace("nb", "mb");
    if nasal_norm != folded {
        bases.push(nasal_norm.clone());
    }
    if let Some(stem) = folded.strip_suffix("sao") {
        bases.push(format!("{stem}cao"));
    }
    if let Some(stem) = folded.strip_suffix("soes") {
        bases.push(format!("{stem}coes"));
    }

    let mut probes = BTreeSet::new();
    const PATTERNS: &[(&str, &str)] = &[
        ("ch", "x"),
        ("x", "ch"),
        ("ss", "s"),
        ("s", "ss"),
        ("s", "z"),
        ("z", "s"),
        ("c", "s"),
        ("s", "c"),
        ("ge", "je"),
        ("gi", "ji"),
        ("je", "ge"),
        ("ji", "gi"),
        ("rr", "r"),
        ("r", "rr"),
        ("x", "xc"),
        ("sc", "xc"),
        ("xc", "c"),
        ("sc", "c"),
        ("s", "sc"),
        ("esce", "exce"),
        ("x", "s"),
        ("s", "x"),
        ("qe", "que"),
        ("qi", "qui"),
        ("qa", "qua"),
    ];

    for base in &bases {
        if base != folded {
            probes.insert(base.clone());
        }
        for &(from, to) in PATTERNS {
            push_replacements(base, from, to, &mut probes);
        }

        if let Some(stem) = base.strip_suffix('n') {
            probes.insert(format!("{stem}m"));
        }
        if let Some(stem) = base.strip_suffix("am") {
            probes.insert(format!("{stem}ao"));
        }
        if let Some(stem) = base.strip_suffix("ao") {
            probes.insert(format!("{stem}am"));
        }

        if base.starts_with(|c| matches!(c, 'a' | 'e' | 'i' | 'o' | 'u')) {
            probes.insert(format!("h{base}"));
        } else if let Some(rest) = base.strip_prefix('h') {
            if !rest.is_empty() {
                probes.insert(rest.to_string());
            }
        }

        let chars: Vec<char> = base.chars().collect();
        for (i, &ch) in chars.iter().enumerate() {
            let swap_vowel = match ch {
                'e' => Some('i'),
                'i' => Some('e'),
                'o' => Some('u'),
                'u' => {
                    let next = chars.get(i + 1).copied();
                    if next.is_none() || next.is_some_and(|n| !matches!(n, 'a' | 'e' | 'i' | 'o' | 'u')) {
                        let mut l_swap = chars.clone();
                        l_swap[i] = 'l';
                        probes.insert(l_swap.into_iter().collect());
                    }
                    Some('o')
                }
                'l' => {
                    let next = chars.get(i + 1).copied();
                    if next.is_none() || next.is_some_and(|n| !matches!(n, 'a' | 'e' | 'i' | 'o' | 'u' | 'h')) {
                        Some('u')
                    } else {
                        None
                    }
                }
                _ => None,
            };
            if let Some(repl) = swap_vowel {
                let mut mutated = chars.clone();
                mutated[i] = repl;
                probes.insert(mutated.into_iter().collect());
            }
        }
    }

    probes.remove(folded);
    probes.into_iter().collect()
}

fn query_phonetic_probes(folded: &str, dict: &Map<Vec<u8>>) -> Vec<(String, u64)> {
    let mut found = Vec::new();
    for probe in generate_phonetic_probes(folded) {
        lookup_exact_or_folded(&probe, dict, &mut found);
    }
    found
}

fn has_circumflex(s: &str) -> bool {
    s.chars().any(|c| matches!(c, 'â' | 'ê' | 'ô'))
}

fn has_ptpt_acute(s: &str) -> bool {
    s.chars().any(|c| matches!(c, 'á' | 'é' | 'ó'))
}

fn first_letters_phonetically_compatible(a_folded: &str, b_folded: &str) -> bool {
    let mut ac = a_folded.chars();
    let mut bc = b_folded.chars();
    let (Some(a0), Some(b0)) = (ac.next(), bc.next()) else {
        return false;
    };
    if a0 == b0 {
        return true;
    }
    if matches!(
        (a0, b0),
        ('g', 'j') | ('j', 'g') | ('e', 'i') | ('i', 'e') | ('o', 'u') | ('u', 'o')
            | ('c', 's') | ('s', 'c') | ('x', 's') | ('s', 'x') | ('c', 'x') | ('x', 'c')
    ) {
        return true;
    }
    if (a0 == 'h' && ac.next() == Some(b0)) || (b0 == 'h' && bc.next() == Some(a0)) {
        return true;
    }
    if ac.next() == Some(b0) && bc.next() == Some(a0) {
        return true;
    }
    false
}

#[derive(Clone, Debug)]
struct CandidateMeta {
    meta: u64,
    from_repeat: bool,
}

fn insert_pool_candidates(
    pool: &mut BTreeMap<String, CandidateMeta>,
    lower: &str,
    items: Vec<(String, u64)>,
    from_repeat: bool,
) {
    for (word, meta) in items {
        if word == lower {
            continue;
        }
        let entry = pool
            .entry(word)
            .or_insert(CandidateMeta { meta, from_repeat });
        entry.meta |= meta;
        entry.from_repeat |= from_repeat;
    }
}

pub fn suggest_spelling(lower: &str, dict: &Map<Vec<u8>>) -> Vec<String> {
    let char_len = lower.chars().count();
    let folded_query = fold_diacritics(lower);
    let query_phonetic = ptbr_phonetic_key(lower);

    let mut pool: BTreeMap<String, CandidateMeta> = BTreeMap::new();

    insert_pool_candidates(
        &mut pool,
        lower,
        query_diacritic_fold(&folded_query, false, dict),
        false,
    );
    if let Some(fixed) = common_accent_fix(&folded_query) {
        if let Some(meta) = dict.get(fixed.as_bytes()) {
            insert_pool_candidates(&mut pool, lower, vec![(fixed.to_string(), meta)], false);
        }
    }
    insert_pool_candidates(
        &mut pool,
        lower,
        collapse_repeated_variants(lower, dict),
        true,
    );
    insert_pool_candidates(
        &mut pool,
        lower,
        query_phonetic_probes(&folded_query, dict),
        false,
    );
    insert_pool_candidates(&mut pool, lower, query_candidates(&folded_query, 1, dict), false);

    if pool.is_empty() && char_len >= 4 {
        insert_pool_candidates(&mut pool, lower, query_candidates(&folded_query, 2, dict), false);
    }

    let mut circumflex_folds: BTreeSet<String> = BTreeSet::new();
    for cand in pool.keys() {
        if has_circumflex(cand) {
            circumflex_folds.insert(fold_diacritics(cand));
        }
    }

    let mut candidates: Vec<(String, CandidateMeta)> = pool.into_iter().collect();
    candidates.sort_by_key(|(cand, info)| {
        let folded_cand = fold_diacritics(cand);
        let archaic_ending = usize::from(
            cand.ends_with("áo") || cand.ends_with("áos") || cand.ends_with("óes"),
        );
        let exact_fold_miss = usize::from(folded_cand != folded_query);
        let meta_missing = usize::from(info.meta == 0);
        let pt_pt_acute_penalty = usize::from(
            char_len >= 3
                && !has_circumflex(cand)
                && has_ptpt_acute(cand)
                && circumflex_folds.contains(&folded_cand),
        );
        let exact_damerau = damerau_levenshtein_distance(lower, cand);

        if exact_fold_miss == 0 && info.meta != 0 {
            let prefer_ao = usize::from(lower.ends_with("ao") && !cand.ends_with("ão"));
            (
                archaic_ending,
                0,
                0,
                meta_missing,
                pt_pt_acute_penalty,
                prefer_ao,
                0,
                exact_damerau,
                0,
            )
        } else {
            let base_cost = if exact_fold_miss == 0 {
                40
            } else {
                weighted_typo_cost(&folded_query, &folded_cand)
            };
            let exact_phonetic = ptbr_phonetic_key(cand) == query_phonetic;
            let effective_cost = if exact_phonetic {
                if info.meta != 0 {
                    base_cost.min(30)
                } else {
                    base_cost.min(38)
                }
            } else {
                base_cost
            };
            let first_diff =
                usize::from(!first_letters_phonetically_compatible(&folded_query, &folded_cand));
            let folded_damerau = damerau_levenshtein_distance(&folded_query, &folded_cand);
            let len_diff = cand.chars().count().abs_diff(char_len);
            (
                archaic_ending,
                1,
                0,
                effective_cost,
                pt_pt_acute_penalty,
                first_diff,
                folded_damerau,
                exact_damerau + len_diff,
                meta_missing,
            )
        }
    });

    let mut out: Vec<String> = candidates.into_iter().map(|(w, _)| w).collect();
    out.truncate(3);
    out
}

fn requires_infinitive_after_ter_que(tokens: &[Token], index: usize) -> bool {
    if index < 2 || tokens[index].preceded_by_newline {
        return false;
    }

    let que = &tokens[index - 1];
    let ter = &tokens[index - 2];
    que.kind == TokenKind::Word
        && que.lower == "que"
        && !que.preceded_by_newline
        && ter.kind == TokenKind::Word
        && ter.lower == "ter"
        && !ter.preceded_by_newline
}

fn is_infinitive(candidate: &str, dict: &Map<Vec<u8>>) -> bool {
    dict.get(candidate.to_lowercase().as_bytes())
        .is_some_and(|bits| {
            WordMeta::from_fst_value(bits).contains(WordMeta::VERBO | WordMeta::INFINITIVO)
        })
}

fn common_accent_fix(lower: &str) -> Option<&'static str> {
    match lower {
        "ola" => Some("olá"),
        "ate" => Some("até"),
        "nao" | "náo" => Some("não"),
        "ja" => Some("já"),
        "so" => Some("só"),
        "tambem" => Some("também"),
        "voce" => Some("você"),
        "voces" => Some("vocês"),
        "entao" => Some("então"),
        "estao" => Some("estão"),
        "sao" => Some("são"),
        "sera" => Some("será"),
        "serao" => Some("serão"),
        "alguem" => Some("alguém"),
        "ninguem" => Some("ninguém"),
        "porem" => Some("porém"),
        "alem" => Some("além"),
        "atras" => Some("atrás"),
        "atraves" => Some("através"),
        "cafe" => Some("café"),
        "mae" => Some("mãe"),
        "irmao" => Some("irmão"),
        "irmaos" => Some("irmãos"),
        "possivel" => Some("possível"),
        "dificil" => Some("difícil"),
        "facil" => Some("fácil"),
        "otimo" => Some("ótimo"),
        "otima" => Some("ótima"),
        "pessimo" => Some("péssimo"),
        "pessima" => Some("péssima"),
        "rapido" => Some("rápido"),
        "rapida" => Some("rápida"),
        "proximo" => Some("próximo"),
        "proxima" => Some("próxima"),
        "ultimo" => Some("último"),
        "ultima" => Some("última"),
        "unico" => Some("único"),
        "unica" => Some("única"),
        "sabado" => Some("sábado"),
        "terca" => Some("terça"),
        "horario" => Some("horário"),
        "codigo" => Some("código"),
        "pagina" => Some("página"),
        "medico" => Some("médico"),
        "coracao" => Some("coração"),
        "atencao" => Some("atenção"),
        "informacao" => Some("informação"),
        "situacao" => Some("situação"),
        "solucao" => Some("solução"),
        "reuniao" => Some("reunião"),
        "opcao" => Some("opção"),
        "funcao" => Some("função"),
        "questao" => Some("questão"),
        "razao" => Some("razão"),
        "opiniao" => Some("opinião"),
        "decisao" => Some("decisão"),
        "versao" => Some("versão"),
        // Palavras cotidianas cuja forma sem acento consta com meta == 0 na FST
        "numero" => Some("número"),
        "cabeca" => Some("cabeça"),
        "nivel" => Some("nível"),
        "niveis" => Some("níveis"),
        "dicionario" => Some("dicionário"),
        "salario" => Some("salário"),
        "obvio" => Some("óbvio"),
        "familia" => Some("família"),
        "privilegio" => Some("privilégio"),
        "agua" => Some("água"),
        "especie" => Some("espécie"),
        "historia" => Some("história"),
        "memoria" => Some("memória"),
        "vitoria" => Some("vitória"),
        "serio" => Some("sério"),
        "tecnico" => Some("técnico"),
        "logico" => Some("lógico"),
        "abraco" => Some("abraço"),
        "arvore" => Some("árvore"),
        "maquina" => Some("máquina"),
        "seculo" => Some("século"),
        "obstaculo" => Some("obstáculo"),
        "episodio" => Some("episódio"),
        "veiculo" => Some("veículo"),
        "vinculo" => Some("vínculo"),
        "capitulo" => Some("capítulo"),
        "titulo" => Some("título"),
        "vitima" => Some("vítima"),
        "musica" => Some("música"),
        "magico" => Some("mágico"),
        "tipico" => Some("típico"),
        _ => None,
    }
}

pub fn check_spelling(tokens: &[Token], dict: &Map<Vec<u8>>, skip_words: &[&str]) -> Vec<Lint> {
    let mut lints = Vec::new();

    for (index, token) in tokens.iter().enumerate() {
        if token.kind != TokenKind::Word {
            continue;
        }
        if token.lower.chars().count() < 2 {
            continue;
        }
        if skip_words.contains(&token.lower.as_str()) {
            continue;
        }
        let upper_count = token.text.chars().filter(|c| c.is_uppercase()).count();
        if upper_count > 1 || (!token.sentence_start && upper_count == 1) {
            continue;
        }

        let needs_infinitive = requires_infinitive_after_ter_que(tokens, index);

        if let Some(fixed) = common_accent_fix(&token.lower) {
            lints.push(Lint {
                span: token.span,
                rule: "ortografia",
                message: format!("Falta acentuação em \"{}\".", token.text),
                suggestions: if !needs_infinitive || is_infinitive(fixed, dict) {
                    vec![match_casing(&token.text, fixed, token.sentence_start)]
                } else {
                    Vec::new()
                },
            });
            continue;
        }

        if is_known_word(&token.lower, dict) {
            continue;
        }

        let raw_suggestions = suggest_spelling(&token.lower, dict);
        let folded_query = fold_diacritics(&token.lower);
        let is_accent_only = raw_suggestions
            .first()
            .is_some_and(|s| fold_diacritics(s) == folded_query);

        let suggestions: Vec<String> = raw_suggestions
            .into_iter()
            .filter(|s| !needs_infinitive || is_infinitive(s, dict))
            .map(|s| match_casing(&token.text, &s, token.sentence_start))
            .filter(|s| s != &token.text)
            .collect();

        let message = if is_accent_only {
            format!("Falta acentuação em \"{}\".", token.text)
        } else {
            format!("Palavra não encontrada: \"{}\".", token.text)
        };

        lints.push(Lint {
            span: token.span,
            rule: "ortografia",
            message,
            suggestions,
        });
    }

    lints
}

#[cfg(test)]
mod tests {
    use fst::MapBuilder;

    use super::*;
    use crate::tokenizer::tokenize;

    fn build_dict(words: &[&str]) -> Map<Vec<u8>> {
        build_dict_with_meta(&words.iter().map(|&w| (w, 1u64)).collect::<Vec<_>>())
    }

    fn build_dict_with_meta(entries: &[(&str, u64)]) -> Map<Vec<u8>> {
        let mut sorted = BTreeMap::new();
        for &(w, m) in entries {
            sorted.insert(w.to_string(), m);
        }
        let mut builder = MapBuilder::memory();
        for (w, m) in sorted {
            builder.insert(w.as_bytes(), m).unwrap();
        }
        Map::new(builder.into_inner().unwrap()).unwrap()
    }

    #[test]
    fn known_words_are_not_flagged_as_spelling_errors() {
        let dict = build_dict(&["bem", "bom", "com", "dia", "pais", "país", "seus", "tudo", "você"]);
        let tokens = tokenize("Bom dia, tudo bem com você e seus pais?", &dict);
        let lints = check_spelling(&tokens, &dict, &[]);
        assert!(lints.is_empty(), "Lints inesperados: {lints:?}");
    }

    #[test]
    fn flags_typos_and_missing_accents() {
        let dict = build_dict(&["casa", "olá", "você"]);
        let tokens = tokenize("ola voce csa", &dict);
        let lints = check_spelling(&tokens, &dict, &[]);
        assert_eq!(lints.len(), 3);
        assert_eq!(lints[0].suggestions, vec!["Olá"]);
        assert_eq!(lints[1].suggestions, vec!["você"]);
        assert_eq!(lints[2].suggestions, vec!["casa"]);
    }

    #[test]
    fn matches_diacritics_across_full_dictionary_and_prefers_ptbr_metadata() {
        let dict = build_dict_with_meta(&[
            ("comunicacão", 0),
            ("comunicação", 0x1801),
            ("configuração", 0x1801),
            ("disponível", 0x1002),
            ("eletrónico", 0x1402),
            ("eletrônico", 0x1402),
            ("necessário", 0x1403),
            ("relatório", 0x1401),
            ("usuário", 0x1403),
        ]);
        assert_eq!(suggest_spelling("comunicacao", &dict)[0], "comunicação");
        assert_eq!(suggest_spelling("configuracao", &dict)[0], "configuração");
        assert_eq!(suggest_spelling("disponivel", &dict)[0], "disponível");
        assert_eq!(suggest_spelling("eletronico", &dict)[0], "eletrônico");
        assert_eq!(suggest_spelling("necessario", &dict)[0], "necessário");
        assert_eq!(suggest_spelling("relatorio", &dict)[0], "relatório");
        assert_eq!(suggest_spelling("usuario", &dict)[0], "usuário");
    }

    #[test]
    fn corrects_damerau_transpositions_and_repeated_letters() {
        let dict = build_dict(&[
            "agora", "conseguir", "fazer", "muito", "não", "obrigado", "passar", "pessoa",
            "porque", "que", "também", "tudo", "você",
        ]);
        assert_eq!(suggest_spelling("poruqe", &dict)[0], "porque");
        assert_eq!(suggest_spelling("qeu", &dict)[0], "que");
        assert_eq!(suggest_spelling("naõ", &dict)[0], "não");
        assert_eq!(suggest_spelling("fzaer", &dict)[0], "fazer");
        assert_eq!(suggest_spelling("agroa", &dict)[0], "agora");
        assert_eq!(suggest_spelling("obirgado", &dict)[0], "obrigado");
        assert_eq!(suggest_spelling("pessao", &dict)[0], "pessoa");
        assert_eq!(suggest_spelling("tduo", &dict)[0], "tudo");
        assert_eq!(suggest_spelling("ocnseguir", &dict)[0], "conseguir");
        assert_eq!(suggest_spelling("tambme", &dict)[0], "também");
        assert_eq!(suggest_spelling("vcoe", &dict)[0], "você");
        assert_eq!(suggest_spelling("muitoo", &dict)[0], "muito");
        assert_eq!(suggest_spelling("muuuuito", &dict)[0], "muito");
        assert_eq!(suggest_spelling("passsar", &dict)[0], "passar");
        assert_eq!(suggest_spelling("naooo", &dict)[0], "não");
    }

    #[test]
    fn ranks_ptbr_phonetic_and_qwerty_confusions_first() {
        let dict = build_dict(&[
            "bonito", "casa", "caba", "chave", "chegar", "considerar", "empresa", "encharcar",
            "enxergar", "errado", "erada", "estão", "exceção", "excesso", "fizeram", "gaito",
            "hoje", "jeito", "mexer", "pesca", "pessoa", "sucesso", "sucedo", "também", "xale",
            "xenar",
        ]);
        assert_eq!(suggest_spelling("geito", &dict)[0], "jeito");
        assert_eq!(suggest_spelling("enchergar", &dict)[0], "enxergar");
        assert_eq!(suggest_spelling("pesoa", &dict)[0], "pessoa");
        assert_eq!(suggest_spelling("conciderar", &dict)[0], "considerar");
        assert_eq!(suggest_spelling("exceçao", &dict)[0], "exceção");
        assert_eq!(suggest_spelling("exeção", &dict)[0], "exceção");
        assert_eq!(suggest_spelling("execao", &dict)[0], "exceção");
        assert_eq!(suggest_spelling("caza", &dict)[0], "casa");
        assert_eq!(suggest_spelling("mecher", &dict)[0], "mexer");
        assert_eq!(suggest_spelling("xave", &dict)[0], "chave");
        assert_eq!(suggest_spelling("xegar", &dict)[0], "chegar");
        assert_eq!(suggest_spelling("tanbem", &dict)[0], "também");
        assert_eq!(suggest_spelling("suceso", &dict)[0], "sucesso");
        assert_eq!(suggest_spelling("erado", &dict)[0], "errado");
        assert_eq!(suggest_spelling("oje", &dict)[0], "hoje");
        assert_eq!(suggest_spelling("estam", &dict)[0], "estão");
        assert_eq!(suggest_spelling("fizerão", &dict)[0], "fizeram");
        assert_eq!(suggest_spelling("inpresa", &dict)[0], "empresa");
        assert_eq!(suggest_spelling("bunito", &dict)[0], "bonito");
    }

    #[test]
    fn handles_hyphenated_compounds_enclitics_and_rejects_invalid_pairs() {
        let dict = build_dict(&[
            "aluno", "amar", "chuva", "construir", "dar", "fazer", "guarda", "lembramos",
            "ouvir", "pôr", "tornar",
        ]);
        assert!(is_known_word("guarda-chuva", &dict));
        assert!(is_known_word("ex-aluno", &dict));
        assert!(is_known_word("fazê-lo", &dict));
        assert!(is_known_word("amá-la", &dict));
        assert!(is_known_word("pô-lo", &dict));
        assert!(is_known_word("ouvi-lo", &dict));
        assert!(is_known_word("construí-lo", &dict));
        assert!(is_known_word("fá-lo", &dict));
        assert!(is_known_word("lembramo-nos", &dict));
        assert!(is_known_word("dar-me", &dict));
        assert!(is_known_word("dir-se-ia", &dict));
        assert!(is_known_word("far-se-á", &dict));
        assert!(is_known_word("dar-te-ei", &dict));
        assert!(is_known_word("tornar-se-á", &dict));
        assert!(is_known_word("fazê-lo-ei", &dict));
        // Sem acento obrigatório deve ser rejeitado (sem falso negativo)
        assert!(!is_known_word("faze-lo", &dict));
        assert!(!is_known_word("ama-la", &dict));
        assert!(!is_known_word("torna-lo", &dict));
        assert!(!is_known_word("xyz-abc", &dict));
        assert!(!is_known_word("abc-guarda", &dict));
    }

    #[test]
    fn finds_late_alphabet_candidates_even_with_many_early_matches() {
        let mut words: Vec<String> = (0..180).map(|i| format!("aa{:03}", i)).collect();
        // Muitas palavras começando com 'a' a distância 2 de "zazzz"
        for i in 0..170 {
            let mut chars: Vec<char> = "aazzz".chars().collect();
            let b0 = b'a' + (i / 26) as u8;
            let b1 = b'a' + (i % 26) as u8;
            chars[0] = b0 as char;
            chars[1] = b1 as char;
            words.push(chars.into_iter().collect());
        }
        words.push("zazza".to_string());
        let refs: Vec<&str> = words.iter().map(|s| s.as_str()).collect();
        let dict = build_dict(&refs);

        let suggestions = suggest_spelling("zazzz", &dict);
        assert!(
            suggestions.iter().any(|s| s == "zazza"),
            "Candidato 'zazza' não apareceu em {suggestions:?}"
        );
    }
}
