use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::env;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};

use flate2::write::GzEncoder;
use flate2::Compression;
use fst::MapBuilder;
use harper_ptbr::meta::{parse_eagles_tag, parse_morphobr_tags, WordMeta};

const RUNTIME_ENCLITICS: &[&str] = &[
    "me", "te", "se", "o", "a", "os", "as", "lo", "la", "los", "las", "no", "na", "nos", "nas",
    "lhe", "lhes", "vos",
];

const RUNTIME_PREFIXES: &[&str] = &[
    "ex", "pre", "pré", "pos", "pós", "pro", "pró", "sub", "re", "co", "bi", "tri", "anti",
    "auto", "mini", "semi", "super", "hiper", "inter", "intra", "extra", "infra", "ultra",
    "micro", "macro", "multi", "neo", "vice", "recém", "arqui", "proto", "pseudo", "supra",
    "hipo", "pan", "circum", "soto", "grão", "grã",
];

const BRAZIL_UF_SUFFIXES: &[&str] = &[
    "-AC", "-AL", "-AM", "-AP", "-BA", "-CE", "-DF", "-ES", "-GO", "-MA", "-MG", "-MS", "-MT",
    "-PA", "-PB", "-PE", "-PI", "-PR", "-RJ", "-RN", "-RO", "-RR", "-RS", "-SC", "-SE", "-SP",
    "-TO",
];

/// Flags do Vero pt_BR.aff que geram códigos estaduais/gentílicos compostos ou ênclises/mesóclises
/// com hífen (as ênclises e mesóclises são validadas dinamicamente em `src/spellcheck.rs`).
fn is_skipped_vero_sfx_flag(flag: char) -> bool {
    matches!(
        flag,
        '5' | '8' | '9' | 'k' | 'm' | 'n' | 'o' | 'p' | 'q' | 'r' | 's' | 'v'
    )
}

/// Flags verbais do Vero pt_BR.aff cujos radicais terminados em `r` são infinitivos.
fn is_vero_verb_infinitive_flag(flag: char) -> bool {
    matches!(
        flag,
        'a' | 'c' | 'd' | 'e' | 'f' | 'g' | 'h' | 'i' | 't' | 'u' | 'w'
    )
}

/// Regras BREAK-only do Vero que truncam o infinitivo (`ar->á`, `er->ê`, `or->ô`) apenas para
/// composição com `-lo/-la` (não são palavras isoladas válidas).
fn is_clitic_only_truncated_infinitive(strip: &str, add: &str, cond: &str) -> bool {
    (strip == "ar" && add == "á" && cond == "ar")
        || (strip == "er" && add == "ê" && matches!(cond, "er" | "[^l]er" | "zer"))
        || (strip == "or" && add == "ô" && cond == "or")
}

fn seed_closed_classes(map: &mut BTreeMap<String, WordMeta>) {
    let closed: &[(&str, WordMeta)] = &[
        ("o", WordMeta::ARTIGO | WordMeta::MASCULINO | WordMeta::SINGULAR),
        ("os", WordMeta::ARTIGO | WordMeta::MASCULINO | WordMeta::PLURAL),
        ("a", WordMeta::ARTIGO | WordMeta::PREPOSICAO | WordMeta::FEMININO | WordMeta::SINGULAR),
        ("as", WordMeta::ARTIGO | WordMeta::FEMININO | WordMeta::PLURAL),
        ("um", WordMeta::ARTIGO | WordMeta::MASCULINO | WordMeta::SINGULAR),
        ("uns", WordMeta::ARTIGO | WordMeta::MASCULINO | WordMeta::PLURAL),
        ("uma", WordMeta::ARTIGO | WordMeta::FEMININO | WordMeta::SINGULAR),
        ("umas", WordMeta::ARTIGO | WordMeta::FEMININO | WordMeta::PLURAL),
        ("à", WordMeta::PREPOSICAO | WordMeta::ARTIGO | WordMeta::FEMININO | WordMeta::SINGULAR),
        ("às", WordMeta::PREPOSICAO | WordMeta::ARTIGO | WordMeta::FEMININO | WordMeta::PLURAL),
        ("àquele", WordMeta::PREPOSICAO | WordMeta::PRONOME | WordMeta::MASCULINO | WordMeta::SINGULAR),
        ("àquela", WordMeta::PREPOSICAO | WordMeta::PRONOME | WordMeta::FEMININO | WordMeta::SINGULAR),
        ("àqueles", WordMeta::PREPOSICAO | WordMeta::PRONOME | WordMeta::MASCULINO | WordMeta::PLURAL),
        ("àquelas", WordMeta::PREPOSICAO | WordMeta::PRONOME | WordMeta::FEMININO | WordMeta::PLURAL),
        ("àquilo", WordMeta::PREPOSICAO | WordMeta::PRONOME),
        ("de", WordMeta::PREPOSICAO),
        ("do", WordMeta::PREPOSICAO | WordMeta::ARTIGO | WordMeta::MASCULINO | WordMeta::SINGULAR),
        ("da", WordMeta::PREPOSICAO | WordMeta::ARTIGO | WordMeta::FEMININO | WordMeta::SINGULAR),
        ("dos", WordMeta::PREPOSICAO | WordMeta::ARTIGO | WordMeta::MASCULINO | WordMeta::PLURAL),
        ("das", WordMeta::PREPOSICAO | WordMeta::ARTIGO | WordMeta::FEMININO | WordMeta::PLURAL),
        ("em", WordMeta::PREPOSICAO),
        ("no", WordMeta::PREPOSICAO | WordMeta::ARTIGO | WordMeta::MASCULINO | WordMeta::SINGULAR),
        ("na", WordMeta::PREPOSICAO | WordMeta::ARTIGO | WordMeta::FEMININO | WordMeta::SINGULAR),
        ("nos", WordMeta::PREPOSICAO | WordMeta::ARTIGO | WordMeta::MASCULINO | WordMeta::PLURAL),
        ("nas", WordMeta::PREPOSICAO | WordMeta::ARTIGO | WordMeta::FEMININO | WordMeta::PLURAL),
        ("num", WordMeta::PREPOSICAO | WordMeta::ARTIGO | WordMeta::MASCULINO | WordMeta::SINGULAR),
        ("numa", WordMeta::PREPOSICAO | WordMeta::ARTIGO | WordMeta::FEMININO | WordMeta::SINGULAR),
        ("para", WordMeta::PREPOSICAO),
        ("pra", WordMeta::PREPOSICAO),
        ("pro", WordMeta::PREPOSICAO),
        ("pras", WordMeta::PREPOSICAO),
        ("pros", WordMeta::PREPOSICAO),
        ("por", WordMeta::PREPOSICAO),
        ("pelo", WordMeta::PREPOSICAO),
        ("pela", WordMeta::PREPOSICAO),
        ("pelos", WordMeta::PREPOSICAO),
        ("pelas", WordMeta::PREPOSICAO),
        ("com", WordMeta::PREPOSICAO),
        ("e", WordMeta::ADVERBIO),
        ("é", WordMeta::VERBO),
        ("tá", WordMeta::VERBO),
        ("tô", WordMeta::VERBO),
        ("tava", WordMeta::VERBO),
        ("tavam", WordMeta::VERBO),
        ("né", WordMeta::ADVERBIO),
        ("cadê", WordMeta::ADVERBIO),
        ("ok", WordMeta::ADVERBIO),
    ];

    for &(word, meta) in closed {
        *map.entry(word.to_string()).or_insert_with(WordMeta::empty) |= meta;
    }
}

/// Vocabulário PT-BR cotidiano contemporâneo ausente do Vero 3.2 (2013), sem termos ambíguos
/// que possam mascarar erros ortográficos comuns em português.
fn seed_modern_ptbr(map: &mut BTreeMap<String, WordMeta>) {
    let m_sg = WordMeta::SUBSTANTIVO | WordMeta::MASCULINO | WordMeta::SINGULAR;
    let m_pl = WordMeta::SUBSTANTIVO | WordMeta::MASCULINO | WordMeta::PLURAL;
    let f_sg = WordMeta::SUBSTANTIVO | WordMeta::FEMININO | WordMeta::SINGULAR;
    let f_pl = WordMeta::SUBSTANTIVO | WordMeta::FEMININO | WordMeta::PLURAL;
    let v_inf = WordMeta::VERBO | WordMeta::INFINITIVO;
    let adv = WordMeta::ADVERBIO;

    let modern: &[(&str, WordMeta)] = &[
        ("pix", m_sg),
        ("smartphone", m_sg),
        ("smartphones", m_pl),
        ("podcast", m_sg),
        ("podcasts", m_pl),
        ("streaming", m_sg),
        ("delivery", m_sg),
        ("influencer", WordMeta::SUBSTANTIVO | WordMeta::MASCULINO | WordMeta::FEMININO | WordMeta::SINGULAR),
        ("influencers", WordMeta::SUBSTANTIVO | WordMeta::MASCULINO | WordMeta::FEMININO | WordMeta::PLURAL),
        ("notebook", m_sg),
        ("notebooks", m_pl),
        ("tablet", m_sg),
        ("tablets", m_pl),
        ("bluetooth", m_sg),
        ("wifi", m_sg),
        ("wi-fi", m_sg),
        ("whatsapp", m_sg),
        ("email", m_sg),
        ("emails", m_pl),
        ("online", adv),
        ("offline", adv),
        ("download", m_sg),
        ("downloads", m_pl),
        ("upload", m_sg),
        ("uploads", m_pl),
        ("login", m_sg),
        ("logout", m_sg),
        ("feedback", m_sg),
        ("feedbacks", m_pl),
        ("backup", m_sg),
        ("backups", m_pl),
        ("layout", m_sg),
        ("layouts", m_pl),
        ("design", m_sg),
        ("designer", WordMeta::SUBSTANTIVO | WordMeta::MASCULINO | WordMeta::FEMININO | WordMeta::SINGULAR),
        ("designers", WordMeta::SUBSTANTIVO | WordMeta::MASCULINO | WordMeta::FEMININO | WordMeta::PLURAL),
        ("software", m_sg),
        ("softwares", m_pl),
        ("hardware", m_sg),
        ("startup", f_sg),
        ("startups", f_pl),
        ("coworking", m_sg),
        ("freelancer", WordMeta::SUBSTANTIVO | WordMeta::MASCULINO | WordMeta::FEMININO | WordMeta::SINGULAR),
        ("freelancers", WordMeta::SUBSTANTIVO | WordMeta::MASCULINO | WordMeta::FEMININO | WordMeta::PLURAL),
        ("playlist", f_sg),
        ("playlists", f_pl),
        ("spoiler", m_sg),
        ("spoilers", m_pl),
        ("selfie", f_sg),
        ("selfies", f_pl),
        ("hashtag", f_sg),
        ("hashtags", f_pl),
        ("home-office", m_sg),
        ("check-in", m_sg),
        ("check-out", m_sg),
        ("print", m_sg),
        ("prints", m_pl),
        ("deploy", m_sg),
        ("ticket", m_sg),
        ("tickets", m_pl),
        ("cache", m_sg),
        ("link", m_sg),
        ("links", m_pl),
        ("site", m_sg),
        ("sites", m_pl),
        ("app", m_sg),
        ("apps", m_pl),
        ("meme", m_sg),
        ("memes", m_pl),
        ("emoji", m_sg),
        ("emojis", m_pl),
        ("chatbot", m_sg),
        ("chatbots", m_pl),
        ("dashboard", m_sg),
        ("dashboards", m_pl),
        ("endpoint", m_sg),
        ("endpoints", m_pl),
        ("prompt", m_sg),
        ("prompts", m_pl),
        ("token", m_sg),
        ("tokens", m_pl),
        ("pixel", m_sg),
        ("pixels", m_pl),
        ("fintech", f_sg),
        ("fintechs", f_pl),
        ("marketplace", m_sg),
        ("marketplaces", m_pl),
        ("e-commerce", m_sg),
        ("hífens", m_pl),
        ("printar", v_inf),
        ("logar", v_inf),
        ("deslogar", v_inf),
        ("resetar", v_inf),
        ("maratonar", v_inf),
        ("google", m_sg),
        ("gmail", m_sg),
        ("youtube", m_sg),
        ("instagram", m_sg),
        ("linkedin", m_sg),
        ("github", m_sg),
        ("chrome", m_sg),
        ("android", m_sg),
        ("outlook", m_sg),
        ("windows", m_sg),
        ("linux", m_sg),
        ("spotify", m_sg),
        ("netflix", f_sg),
        ("uber", m_sg),
        ("ifood", m_sg),
        ("nubank", m_sg),
        ("zoom", m_sg),
        ("slack", m_sg),
        ("teams", m_sg),
        ("notion", m_sg),
        ("figma", m_sg),
        ("canva", m_sg),
        ("excel", m_sg),
        ("powerpoint", m_sg),
        ("pdf", m_sg),
        ("pdfs", m_pl),
    ];

    for &(word, meta) in modern {
        *map.entry(word.to_string()).or_insert_with(WordMeta::empty) |= meta;
    }
}

fn decode_line(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => bytes.iter().map(|&b| b as char).collect(),
    }
}

fn is_valid_simple_word(clean: &str) -> bool {
    clean.chars().count() >= 2
        && !clean.starts_with('-')
        && !clean.ends_with('-')
        && !clean.contains("--")
        && clean.chars().all(|c| c.is_alphabetic() || c == '-')
}

#[derive(Clone, Debug)]
enum CondAtom {
    Any,
    Literal(char),
    Set { negated: bool, chars: Vec<char> },
}

impl CondAtom {
    fn matches(&self, ch: char) -> bool {
        match self {
            CondAtom::Any => true,
            CondAtom::Literal(c) => ch == *c,
            CondAtom::Set { negated, chars } => {
                let contains = chars.contains(&ch);
                if *negated { !contains } else { contains }
            }
        }
    }
}

#[derive(Clone, Debug)]
struct HunspellCond {
    atoms: Vec<CondAtom>,
}

impl HunspellCond {
    fn parse(cond: &str) -> Option<Self> {
        if cond == "." {
            return None;
        }
        let mut atoms = Vec::new();
        let mut chars = cond.chars().peekable();
        while let Some(ch) = chars.next() {
            match ch {
                '.' => atoms.push(CondAtom::Any),
                '[' => {
                    let negated = chars.peek() == Some(&'^');
                    if negated {
                        chars.next();
                    }
                    let mut set = Vec::new();
                    for c in chars.by_ref() {
                        if c == ']' {
                            break;
                        }
                        set.push(c);
                    }
                    atoms.push(CondAtom::Set {
                        negated,
                        chars: set,
                    });
                }
                other => atoms.push(CondAtom::Literal(other)),
            }
        }
        Some(Self { atoms })
    }

    fn matches_suffix(&self, word: &str) -> bool {
        let wchars: Vec<char> = word.chars().collect();
        if wchars.len() < self.atoms.len() {
            return false;
        }
        let start = wchars.len() - self.atoms.len();
        wchars[start..]
            .iter()
            .zip(&self.atoms)
            .all(|(&c, atom)| atom.matches(c))
    }

    fn matches_prefix(&self, word: &str) -> bool {
        let mut wchars = word.chars();
        for atom in &self.atoms {
            match wchars.next() {
                Some(c) if atom.matches(c) => {}
                _ => return false,
            }
        }
        true
    }
}

#[derive(Clone, Debug)]
struct AffixRule {
    strip: String,
    add: String,
    cont_flags: Vec<char>,
    cond: Option<HunspellCond>,
}

struct HunspellAff {
    pfx: HashMap<char, Vec<AffixRule>>,
    sfx: HashMap<char, Vec<AffixRule>>,
    forbidden_flag: Option<char>,
    warn_flag: Option<char>,
}

impl HunspellAff {
    fn load(path: &Path) -> Result<Self, Box<dyn std::error::Error>> {
        let file = File::open(path)?;
        let mut reader = BufReader::new(file);
        let mut raw = Vec::new();

        let mut pfx: HashMap<char, Vec<AffixRule>> = HashMap::new();
        let mut sfx: HashMap<char, Vec<AffixRule>> = HashMap::new();
        let mut forbidden_flag = None;
        let mut warn_flag = None;

        while reader.read_until(b'\n', &mut raw)? > 0 {
            let line = decode_line(&raw);
            raw.clear();
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            let parts: Vec<&str> = trimmed.split_whitespace().collect();
            match parts[0] {
                "FORBIDDENWORD" if parts.len() >= 2 => {
                    forbidden_flag = parts[1].chars().next();
                }
                "WARN" if parts.len() >= 2 => {
                    warn_flag = parts[1].chars().next();
                }
                "PFX" | "SFX" if parts.len() >= 5 => {
                    let Some(flag) = parts[1].chars().next() else {
                        continue;
                    };
                    if parts[0] == "SFX" && is_skipped_vero_sfx_flag(flag) {
                        continue;
                    }
                    let strip = if parts[2] == "0" {
                        String::new()
                    } else {
                        parts[2].to_string()
                    };
                    let (add_part, cont_part) = match parts[3].split_once('/') {
                        Some((a, c)) => (a, c),
                        None => (parts[3], ""),
                    };
                    let add = if add_part == "0" {
                        String::new()
                    } else {
                        add_part.to_string()
                    };
                    let cond_str = parts[4];
                    if parts[0] == "SFX"
                        && is_clitic_only_truncated_infinitive(&strip, &add, cond_str)
                    {
                        continue;
                    }
                    let rule = AffixRule {
                        strip,
                        add,
                        cont_flags: cont_part.chars().collect(),
                        cond: HunspellCond::parse(cond_str),
                    };
                    if parts[0] == "PFX" {
                        pfx.entry(flag).or_default().push(rule);
                    } else {
                        sfx.entry(flag).or_default().push(rule);
                    }
                }
                _ => {}
            }
        }

        Ok(Self {
            pfx,
            sfx,
            forbidden_flag,
            warn_flag,
        })
    }

    fn apply_sfx<'a>(&'a self, word: &str, flag: char, out: &mut Vec<(String, &'a [char])>) {
        let Some(rules) = self.sfx.get(&flag) else {
            return;
        };
        for rule in rules {
            if let Some(cond) = &rule.cond {
                if !cond.matches_suffix(word) {
                    continue;
                }
            }
            if !rule.strip.is_empty() && !word.ends_with(&rule.strip) {
                continue;
            }
            let base = &word[..word.len() - rule.strip.len()];
            let mut formed = String::with_capacity(base.len() + rule.add.len());
            formed.push_str(base);
            formed.push_str(&rule.add);
            out.push((formed, &rule.cont_flags));
        }
    }

    fn apply_pfx<'a>(&'a self, word: &str, flag: char, out: &mut Vec<(String, &'a [char])>) {
        let Some(rules) = self.pfx.get(&flag) else {
            return;
        };
        for rule in rules {
            if let Some(cond) = &rule.cond {
                if !cond.matches_prefix(word) {
                    continue;
                }
            }
            if !rule.strip.is_empty() && !word.starts_with(&rule.strip) {
                continue;
            }
            let rest = &word[rule.strip.len()..];
            let mut formed = String::with_capacity(rule.add.len() + rest.len());
            formed.push_str(&rule.add);
            formed.push_str(rest);
            out.push((formed, &rule.cont_flags));
        }
    }
}

fn is_all_caps_acronym(stem: &str) -> bool {
    let char_count = stem.chars().count();
    char_count >= 2 && stem == stem.to_uppercase() && stem != stem.to_lowercase()
}

/// Formas arcaicas/raríssimas do Vero que coincidem com erros ortográficos muito frequentes
/// em PT-BR cotidiano (ex.: "erado" do verbo arcaico "erar" mascarando "errado").
const EXCLUDED_TYPO_TRAPS: &[&str] = &[
    "erado", "erada", "erados", "eradas",
    "estrupo", "trouce", "massimo", "intender",
    "abracar", "abraco", "abracos",
    "faco", "peco", "moco", "raca",
    "arros", "feros", "atros", "lus",
    "vantajem", "passajem", "linguajem",
    "aniversario", "empresario", "secretario", "voluntario",
];

fn load_hunspell_dic(
    dic_path: &Path,
    aff_path: &Path,
    lexicon: &mut BTreeMap<String, WordMeta>,
    hyphen_candidates: &mut BTreeSet<String>,
    forbidden_words: &mut BTreeSet<String>,
) -> Result<(), Box<dyn std::error::Error>> {
    let aff = HunspellAff::load(aff_path)?;
    let file = File::open(dic_path)?;
    let mut reader = BufReader::new(file);
    let mut raw = Vec::new();
    let mut first_line = true;

    let mut sfx_forms: Vec<(String, &[char])> = Vec::new();
    let mut pfx_forms: Vec<(String, &[char])> = Vec::new();
    let mut sub_forms: Vec<(String, &[char])> = Vec::new();

    let insert_word = |w: &str,
                           meta: WordMeta,
                           lex: &mut BTreeMap<String, WordMeta>,
                           hyphs: &mut BTreeSet<String>| {
        let lower = w.to_lowercase();
        if !is_valid_simple_word(&lower) {
            return;
        }
        if lower.contains('-') {
            hyphs.insert(lower);
        } else {
            *lex.entry(lower).or_insert_with(WordMeta::empty) |= meta;
        }
    };

    while reader.read_until(b'\n', &mut raw)? > 0 {
        let line = decode_line(&raw);
        raw.clear();
        let trimmed = line.trim();
        if first_line {
            first_line = false;
            if trimmed.chars().all(|c| c.is_ascii_digit()) {
                continue;
            }
        }
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }

        let entry = trimmed.split_whitespace().next().unwrap_or("");
        let (stem, flags_str) = match entry.split_once('/') {
            Some((s, f)) => (s, f),
            None => (entry, ""),
        };

        if let Some(fb) = aff.forbidden_flag {
            if flags_str.contains(fb) {
                forbidden_words.insert(stem.to_lowercase());
                continue;
            }
        }
        if let Some(wn) = aff.warn_flag {
            if flags_str.contains(wn) {
                continue;
            }
        }
        if BRAZIL_UF_SUFFIXES.iter().any(|uf| stem.ends_with(uf)) {
            continue;
        }
        if is_all_caps_acronym(stem) {
            continue;
        }
        if stem.contains('.') || stem.contains('\'') || stem.chars().any(|c| c.is_ascii_digit()) {
            continue;
        }

        let flags: Vec<char> = flags_str.chars().collect();
        let is_verb_inf = stem.ends_with('r')
            && flags.iter().any(|&f| is_vero_verb_infinitive_flag(f));
        let stem_meta = if is_verb_inf {
            WordMeta::VERBO | WordMeta::INFINITIVO
        } else {
            WordMeta::empty()
        };

        insert_word(stem, stem_meta, lexicon, hyphen_candidates);

        if flags.is_empty() {
            continue;
        }

        sfx_forms.clear();
        pfx_forms.clear();
        for &f in &flags {
            if aff.sfx.contains_key(&f) {
                aff.apply_sfx(stem, f, &mut sfx_forms);
            }
            if aff.pfx.contains_key(&f) {
                aff.apply_pfx(stem, f, &mut pfx_forms);
            }
        }

        for &(ref w, cont) in &sfx_forms {
            insert_word(w, WordMeta::empty(), lexicon, hyphen_candidates);
            for &f2 in cont {
                if aff.sfx.contains_key(&f2) {
                    sub_forms.clear();
                    aff.apply_sfx(w, f2, &mut sub_forms);
                    for (w2, _) in &sub_forms {
                        insert_word(w2, WordMeta::empty(), lexicon, hyphen_candidates);
                    }
                }
            }
        }

        for (pw, _) in &pfx_forms {
            let pw_meta = if is_verb_inf && !pw.contains('-') {
                WordMeta::VERBO | WordMeta::INFINITIVO
            } else {
                WordMeta::empty()
            };
            insert_word(pw, pw_meta, lexicon, hyphen_candidates);
            for &f in &flags {
                if aff.sfx.contains_key(&f) {
                    sub_forms.clear();
                    aff.apply_sfx(pw, f, &mut sub_forms);
                    for (cw, _) in &sub_forms {
                        insert_word(cw, WordMeta::empty(), lexicon, hyphen_candidates);
                    }
                }
            }
        }
    }

    Ok(())
}

fn is_decomposable_hyphen_word(word: &str, lexicon: &BTreeMap<String, WordMeta>) -> bool {
    let parts: Vec<&str> = word.split('-').collect();
    if parts.len() < 2 || parts.iter().any(|p| p.is_empty()) {
        return false;
    }
    let all_recognized = parts.iter().all(|p| {
        lexicon.contains_key(*p)
            || RUNTIME_ENCLITICS.contains(p)
            || RUNTIME_PREFIXES.contains(p)
    });
    let has_dict_word = parts.iter().any(|p| lexicon.contains_key(*p));
    all_recognized && has_dict_word
}

fn apply_meta(lexicon: &mut BTreeMap<String, WordMeta>, key: String, meta: WordMeta, enrich_only: bool) {
    if enrich_only {
        if let Some(existing) = lexicon.get_mut(&key) {
            *existing |= meta;
        }
    } else {
        *lexicon.entry(key).or_insert_with(WordMeta::empty) |= meta;
    }
}

fn parse_dict_line(trimmed: &str, lexicon: &mut BTreeMap<String, WordMeta>, enrich_only: bool) {
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return;
    }

    // Formato XML: <w f="...">palavra</w>
    if trimmed.starts_with('<') {
        if trimmed.starts_with("<w") && trimmed.ends_with("</w>") {
            if let Some((_, after_open)) = trimmed.split_once('>') {
                if let Some((word, _)) = after_open.rsplit_once('<') {
                    let key = word.trim().to_lowercase();
                    if is_valid_simple_word(&key) {
                        apply_meta(lexicon, key, WordMeta::empty(), enrich_only);
                    }
                }
            }
        }
        return;
    }

    let tab_parts: Vec<&str> = trimmed.split('\t').collect();

    if tab_parts.len() == 2 && tab_parts[1].contains('+') {
        // Formato MorphoBr: surface\tlemma+TAG+...
        let key = tab_parts[0].trim().to_lowercase();
        if is_valid_simple_word(&key) {
            let meta = parse_morphobr_tags(tab_parts[1].trim());
            apply_meta(lexicon, key, meta, enrich_only);
        }
    } else if tab_parts.len() >= 3 {
        // Formato LanguageTool tab: surface\tlemma\tEAGLES_TAG
        let key = tab_parts[0].trim().to_lowercase();
        if !key.is_empty() && !key.contains(' ') {
            let meta = parse_eagles_tag(tab_parts[2].trim());
            apply_meta(lexicon, key, meta, enrich_only);
        }
    } else if !trimmed.contains('\t') {
        if let Some((word_part, rhs)) = trimmed.split_once('=') {
            // Formato src-dict do LanguageTool: fazer=V;model:fazer;src: LT;
            let key = word_part.trim().to_lowercase();
            let tag = rhs.split(';').next().unwrap_or("").trim();
            if is_valid_simple_word(&key) && !tag.is_empty() {
                let mut meta = parse_eagles_tag(tag);
                if tag == "V"
                    || tag.starts_with("VMN")
                    || tag.starts_with("VSN")
                    || tag.starts_with("VAN")
                {
                    meta |= WordMeta::VERBO | WordMeta::INFINITIVO;
                }
                apply_meta(lexicon, key, meta, enrich_only);
            }
        } else if !trimmed.contains(' ') && !trimmed.starts_with(|c: char| c.is_ascii_digit()) {
            // Listas simples / hunspell .dic sem .aff (ex.: guarda-chuva/N)
            let clean = trimmed.split('/').next().unwrap_or("").trim().to_lowercase();
            if is_valid_simple_word(&clean) {
                apply_meta(lexicon, clean, WordMeta::empty(), enrich_only);
            }
        } else {
            // Formato FreeLing espaço: surface lemma1 TAG1 [lemma2 TAG2 ...]
            let ws_parts: Vec<&str> = trimmed.split_whitespace().collect();
            if ws_parts.len() >= 3 && (ws_parts.len() - 1) % 2 == 0 {
                let key = ws_parts[0].to_lowercase();
                if is_valid_simple_word(&key) {
                    let mut meta = WordMeta::empty();
                    for pair in ws_parts[1..].chunks(2) {
                        meta |= parse_eagles_tag(pair[1]);
                    }
                    apply_meta(lexicon, key, meta, enrich_only);
                }
            }
        }
    }
}

fn collect_input_files(paths: &[String]) -> Result<Vec<PathBuf>, Box<dyn std::error::Error>> {
    let mut files = Vec::new();
    for raw in paths {
        let p = PathBuf::from(raw);
        if p.is_dir() {
            let mut entries: Vec<PathBuf> = fs::read_dir(&p)?
                .filter_map(|e| e.ok().map(|de| de.path()))
                .filter(|path| path.is_file())
                .collect();
            entries.sort();
            files.extend(entries);
        } else {
            files.push(p);
        }
    }
    Ok(files)
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = env::args().collect();
    if args.len() < 3 {
        eprintln!(
            "Uso: cargo run --release --bin build_dict -- <saida.fst|saida.fst.gz> <arquivo_ou_dir1> [...]"
        );
        std::process::exit(1);
    }

    let output_path = &args[1];
    let inputs = collect_input_files(&args[2..])?;

    let mut dic_inputs = Vec::new();
    let mut other_inputs = Vec::new();
    for path in inputs {
        let is_hunspell_dic = path.extension().and_then(|e| e.to_str()) == Some("dic")
            && path.with_extension("aff").is_file();
        if is_hunspell_dic {
            dic_inputs.push(path);
        } else {
            other_inputs.push(path);
        }
    }

    let mut lexicon: BTreeMap<String, WordMeta> = BTreeMap::new();
    let mut hyphen_candidates: BTreeSet<String> = BTreeSet::new();
    let mut forbidden_words: BTreeSet<String> = BTreeSet::new();
    seed_closed_classes(&mut lexicon);

    let has_authoritative_dic = !dic_inputs.is_empty();
    if has_authoritative_dic {
        seed_modern_ptbr(&mut lexicon);
        for dic_path in &dic_inputs {
            let aff_path = dic_path.with_extension("aff");
            load_hunspell_dic(
                dic_path,
                aff_path.as_path(),
                &mut lexicon,
                &mut hyphen_candidates,
                &mut forbidden_words,
            )?;
            println!(
                "Expandido Hunspell: {} + {} ({} formas base, {} compostos com hífen)",
                dic_path.display(),
                aff_path.display(),
                lexicon.len(),
                hyphen_candidates.len()
            );
        }
    }

    for input_path in &other_inputs {
        let file = File::open(input_path)?;
        let mut reader = BufReader::new(file);
        let mut raw = Vec::new();

        while reader.read_until(b'\n', &mut raw)? > 0 {
            let line = decode_line(&raw);
            raw.clear();
            parse_dict_line(line.trim(), &mut lexicon, has_authoritative_dic);
        }
        println!(
            "Carregado{}: {}",
            if has_authoritative_dic {
                " (enriquecimento morfológico)"
            } else {
                ""
            },
            input_path.display()
        );
    }

    // Reaplica classes fechadas por cima para garantir metadados exatos de artigos/preposições
    seed_closed_classes(&mut lexicon);

    // Remove palavras proibidas pelo Hunspell (FORBIDDENWORD) e armadilhas arcaicas de erro comum
    for fb in &forbidden_words {
        lexicon.remove(fb);
        hyphen_candidates.remove(fb);
    }
    if has_authoritative_dic {
        for &trap in EXCLUDED_TYPO_TRAPS {
            lexicon.remove(trap);
            hyphen_candidates.remove(trap);
        }
    }

    let mut kept_hyphens = 0usize;
    for hyph in hyphen_candidates {
        if !is_decomposable_hyphen_word(&hyph, &lexicon) {
            lexicon.entry(hyph).or_insert_with(WordMeta::empty);
            kept_hyphens += 1;
        }
    }
    if has_authoritative_dic {
        println!("Compostos irredutíveis com hífen mantidos na FST: {kept_hyphens}");
    }

    let mut fst_bytes = Vec::new();
    {
        let mut builder = MapBuilder::new(&mut fst_bytes)?;
        let mut distinct_codes = BTreeSet::new();
        let mut annotated_count = 0usize;
        for (word, meta) in &lexicon {
            let code = meta.to_fst_code();
            if code != 0 {
                annotated_count += 1;
            }
            distinct_codes.insert(code);
            builder.insert(word.as_bytes(), code)?;
        }
        builder.finish()?;
        println!(
            "FST construído: {} formas únicas ({} com metadados, {} códigos distintos), {} bytes brutos.",
            lexicon.len(),
            annotated_count,
            distinct_codes.len(),
            fst_bytes.len()
        );
    }

    if output_path.ends_with(".gz") {
        let out_file = BufWriter::new(File::create(output_path)?);
        let mut encoder = GzEncoder::new(out_file, Compression::best());
        encoder.write_all(&fst_bytes)?;
        let mut inner = encoder.finish()?;
        inner.flush()?;
        let gz_len = fs::metadata(output_path)?.len();
        println!("FST comprimido salvo em {output_path}: {gz_len} bytes.");
    } else {
        fs::write(output_path, &fst_bytes)?;
        println!("FST salvo em {output_path}: {} bytes.", fst_bytes.len());
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tab_formats_even_if_equal_sign_is_present() {
        let mut lex = BTreeMap::new();
        parse_dict_line("fazer\tfazer\tVMN0000", &mut lex, false);
        parse_dict_line("a=b\ta=b\tNCMS000", &mut lex, false);
        parse_dict_line("carros\tcarro+N+M+PL", &mut lex, false);
        parse_dict_line("cantar=V;model:cantar;src:LT;", &mut lex, false);

        assert!(lex
            .get("fazer")
            .unwrap()
            .contains(WordMeta::VERBO | WordMeta::INFINITIVO));
        assert!(lex
            .get("a=b")
            .unwrap()
            .contains(WordMeta::SUBSTANTIVO | WordMeta::MASCULINO));
        assert!(lex
            .get("carros")
            .unwrap()
            .contains(WordMeta::SUBSTANTIVO | WordMeta::PLURAL));
        assert!(lex
            .get("cantar")
            .unwrap()
            .contains(WordMeta::VERBO | WordMeta::INFINITIVO));
    }

    #[test]
    fn rejects_invalid_hyphen_only_or_edge_hyphen_words() {
        let mut lex = BTreeMap::new();
        parse_dict_line("--", &mut lex, false);
        parse_dict_line("-abc", &mut lex, false);
        parse_dict_line("abc-", &mut lex, false);
        parse_dict_line("guarda--chuva", &mut lex, false);
        parse_dict_line("guarda-chuva/N", &mut lex, false);

        assert!(!lex.contains_key("--"));
        assert!(!lex.contains_key("-abc"));
        assert!(!lex.contains_key("abc-"));
        assert!(!lex.contains_key("guarda--chuva"));
        assert!(lex.contains_key("guarda-chuva"));
    }

    #[test]
    fn hunspell_cond_matches_sets_negation_and_literals() {
        let cond = HunspellCond::parse("[^cgç]ar").unwrap();
        assert!(cond.matches_suffix("falar"));
        assert!(!cond.matches_suffix("ficar"));
        assert!(!cond.matches_suffix("pagar"));
        assert!(!cond.matches_suffix("caçar"));

        let pcond = HunspellCond::parse("[iíh]").unwrap();
        assert!(pcond.matches_prefix("inflamatório"));
        assert!(pcond.matches_prefix("higiênico"));
        assert!(!pcond.matches_prefix("social"));
    }
}
