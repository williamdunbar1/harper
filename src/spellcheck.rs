use fst::{Automaton, IntoStreamer, Map, Streamer};

use crate::linters::Lint;
use crate::tokenizer::{Token, TokenKind};

#[derive(Clone, Debug)]
struct LevState {
    row: Vec<usize>,
    buf: [u8; 4],
    buf_len: u8,
    invalid: bool,
}

struct Utf8Levenshtein {
    query: Vec<char>,
    max_dist: usize,
}

impl Utf8Levenshtein {
    fn new(query: &str, max_dist: usize) -> Self {
        Self {
            query: query.chars().collect(),
            max_dist,
        }
    }

    fn step_row(&self, prev: &[usize], ch: char) -> Vec<usize> {
        let mut next = vec![0; self.query.len() + 1];
        next[0] = prev[0] + 1;
        for (j, &qch) in self.query.iter().enumerate() {
            let cost = usize::from(ch != qch);
            next[j + 1] = (prev[j + 1] + 1)
                .min(next[j] + 1)
                .min(prev[j] + cost);
        }
        next
    }
}

fn utf8_char_width(first_byte: u8) -> usize {
    match first_byte {
        0x00..=0x7F => 1,
        0xC2..=0xDF => 2,
        0xE0..=0xEF => 3,
        0xF0..=0xF4 => 4,
        _ => 0,
    }
}

impl Automaton for Utf8Levenshtein {
    type State = LevState;

    fn start(&self) -> Self::State {
        LevState {
            row: (0..=self.query.len()).collect(),
            buf: [0; 4],
            buf_len: 0,
            invalid: false,
        }
    }

    fn is_match(&self, state: &Self::State) -> bool {
        !state.invalid
            && state.buf_len == 0
            && state.row.last().copied().unwrap_or(usize::MAX) <= self.max_dist
    }

    fn can_match(&self, state: &Self::State) -> bool {
        !state.invalid
            && state.row.iter().copied().min().unwrap_or(usize::MAX) <= self.max_dist
    }

    fn accept(&self, state: &Self::State, byte: u8) -> Self::State {
        if state.invalid {
            return state.clone();
        }

        let mut next = state.clone();
        let idx = next.buf_len as usize;
        if idx >= 4 {
            next.invalid = true;
            return next;
        }

        next.buf[idx] = byte;
        next.buf_len += 1;

        let expected_len = utf8_char_width(next.buf[0]);
        if expected_len == 0 {
            next.invalid = true;
            return next;
        }

        if (next.buf_len as usize) == expected_len {
            match std::str::from_utf8(&next.buf[..expected_len]) {
                Ok(s) => {
                    if let Some(ch) = s.chars().next() {
                        next.row = self.step_row(&next.row, ch);
                        next.buf_len = 0;
                    } else {
                        next.invalid = true;
                    }
                }
                Err(_) => {
                    next.invalid = true;
                }
            }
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

fn fold_diacritics(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            'á' | 'à' | 'â' | 'ã' | 'ä' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'í' | 'ì' | 'î' | 'ï' => 'i',
            'ó' | 'ò' | 'ô' | 'õ' | 'ö' => 'o',
            'ú' | 'ù' | 'û' | 'ü' => 'u',
            'ç' => 'c',
            'ñ' => 'n',
            other => other,
        })
        .collect()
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

const COMMON_PREFIXES: &[&str] = &[
    "ex", "pre", "pré", "pos", "pós", "pro", "pró", "sub", "re", "co", "bi", "tri", "anti",
    "auto", "mini", "semi", "super", "hiper", "inter", "intra", "ultra", "micro", "macro",
    "multi", "neo", "vice",
];

fn is_known_word(lower: &str, dict: &Map<Vec<u8>>) -> bool {
    if dict.contains_key(lower.as_bytes()) {
        return true;
    }
    if lower.contains('-') {
        let parts: Vec<&str> = lower.split('-').collect();
        if parts.len() >= 2 && !parts.iter().any(|p| p.is_empty()) {
            if parts.len() == 2 && matches!(parts[1], "lo" | "la" | "los" | "las") {
                let stem_inf = format!("{}r", fold_diacritics(parts[0]));
                if dict.contains_key(parts[0].as_bytes()) || dict.contains_key(stem_inf.as_bytes()) {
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

fn levenshtein_distance(a: &str, b: &str) -> usize {
    let a_chars: Vec<char> = a.chars().collect();
    let b_chars: Vec<char> = b.chars().collect();
    let mut prev: Vec<usize> = (0..=b_chars.len()).collect();
    let mut curr = vec![0; b_chars.len() + 1];

    for (i, &ca) in a_chars.iter().enumerate() {
        curr[0] = i + 1;
        for (j, &cb) in b_chars.iter().enumerate() {
            let cost = usize::from(ca != cb);
            curr[j + 1] = (prev[j + 1] + 1)
                .min(curr[j] + 1)
                .min(prev[j] + cost);
        }
        prev.clone_from_slice(&curr);
    }
    prev[b_chars.len()]
}

fn query_candidates(lower: &str, max_dist: usize, dict: &Map<Vec<u8>>) -> Vec<String> {
    let aut = Utf8Levenshtein::new(lower, max_dist);
    let mut stream = dict.search(aut).into_stream();

    if max_dist <= 1 {
        let mut found = Vec::new();
        while let Some((key, _)) = stream.next() {
            if let Ok(word) = std::str::from_utf8(key) {
                if !word.contains('-') {
                    found.push(word.to_string());
                    if found.len() >= 500 {
                        break;
                    }
                }
            }
        }
        return found;
    }

    let first_char = lower.chars().next();
    let mut same_first = Vec::new();
    let mut others = Vec::new();

    while let Some((key, _)) = stream.next() {
        if let Ok(word) = std::str::from_utf8(key) {
            if !word.contains('-') {
                if word.chars().next() == first_char {
                    if same_first.len() < 250 {
                        same_first.push(word.to_string());
                    }
                } else if others.len() < 150 {
                    others.push(word.to_string());
                }
                if same_first.len() >= 250 && others.len() >= 150 {
                    break;
                }
            }
        }
    }

    same_first.extend(others);
    same_first
}

pub fn suggest_spelling(lower: &str, dict: &Map<Vec<u8>>) -> Vec<String> {
    let char_len = lower.chars().count();
    let mut candidates = query_candidates(lower, 1, dict);

    if candidates.is_empty() && char_len >= 5 {
        candidates = query_candidates(lower, 2, dict);
    }

    let folded_query = fold_diacritics(lower);
    let first_char = lower.chars().next();

    candidates.sort_by_key(|cand| {
        let dist = levenshtein_distance(lower, cand);
        let accent_match = usize::from(fold_diacritics(cand) != folded_query);
        let archaic_ending = usize::from(
            cand.ends_with("áo") || cand.ends_with("áos") || cand.ends_with("óes"),
        );
        let prefer_tilde_ao = usize::from(lower.ends_with("ao") && !cand.ends_with("ão"));
        let same_first = usize::from(cand.chars().next() != first_char);
        let len_diff = cand.chars().count().abs_diff(char_len);
        (
            archaic_ending,
            accent_match,
            prefer_tilde_ao,
            dist,
            same_first,
            len_diff,
        )
    });

    candidates.dedup();
    candidates.truncate(3);
    candidates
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
        _ => None,
    }
}

pub fn check_spelling(tokens: &[Token], dict: &Map<Vec<u8>>, skip_words: &[&str]) -> Vec<Lint> {
    let mut lints = Vec::new();

    for token in tokens {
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

        if let Some(fixed) = common_accent_fix(&token.lower) {
            lints.push(Lint {
                span: token.span,
                rule: "ortografia",
                message: format!("Falta acentuação em \"{}\".", token.text),
                suggestions: vec![match_casing(&token.text, fixed, token.sentence_start)],
            });
            continue;
        }

        if is_known_word(&token.lower, dict) {
            continue;
        }

        let raw_suggestions = suggest_spelling(&token.lower, dict);
        let suggestions: Vec<String> = raw_suggestions
            .into_iter()
            .map(|s| match_casing(&token.text, &s, token.sentence_start))
            .filter(|s| s != &token.text)
            .collect();

        lints.push(Lint {
            span: token.span,
            rule: "ortografia",
            message: format!("Palavra não encontrada: \"{}\".", token.text),
            suggestions,
        });
    }

    lints
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use fst::MapBuilder;

    use super::*;
    use crate::tokenizer::tokenize;

    fn build_dict(words: &[&str]) -> Map<Vec<u8>> {
        let mut sorted = BTreeSet::new();
        for w in words {
            sorted.insert(w.to_string());
        }
        let mut builder = MapBuilder::memory();
        for w in sorted {
            builder.insert(w.as_bytes(), 0).unwrap();
        }
        Map::new(builder.into_inner().unwrap()).unwrap()
    }

    #[test]
    fn known_words_are_not_flagged_as_spelling_errors() {
        let dict = build_dict(&["bem", "bom", "com", "dia", "tudo", "você"]);
        let tokens = tokenize("Bom dia, tudo bem com você?", &dict);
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
    fn handles_hyphenated_compounds_enclitics_and_rejects_invalid_pairs() {
        let dict = build_dict(&["aluno", "amar", "chuva", "dar", "fazer", "guarda"]);
        assert!(is_known_word("guarda-chuva", &dict));
        assert!(is_known_word("ex-aluno", &dict));
        assert!(is_known_word("fazê-lo", &dict));
        assert!(is_known_word("amá-la", &dict));
        assert!(is_known_word("dar-me", &dict));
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