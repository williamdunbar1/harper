use crate::spellcheck::{fold_char as spellcheck_fold_char, Utf8DamerauLevenshtein};
use fst::{IntoStreamer, Map, Streamer};

// Compact PT-BR n-gram data embedded in the extension.
// Prefix keys are stored lowercase and diacritic-folded so inputs with or
// without accents/casing match consistently. Every output candidate is in
// standard accented PT-BR and validated against the MIT-distributed FST.

const AFTER_COMMA_TRIGRAMS: &[(&str, &str, u32)] = &[
    ("bom dia", "tudo", 34),
    ("boa tarde", "tudo", 34),
    ("boa noite", "tudo", 34),
    ("na verdade", "eu", 26),
    ("por exemplo", "quando", 24),
    ("ou seja", "não", 24),
    ("alem disso", "também", 26),
    ("por enquanto", "está", 26),
    ("muito obrigado", "pela", 28),
    ("muito obrigada", "pela", 28),
    ("por favor", "me", 28),
    ("por gentileza", "me", 28),
    ("tudo bem", "com", 26),
];

const FOURGRAMS: &[(&str, &str, u32)] = &[
    ("bom dia a", "todos", 34),
    ("boa tarde a", "todos", 34),
    ("boa noite a", "todos", 34),
    ("bom dia tudo", "bem", 34),
    ("boa tarde tudo", "bem", 34),
    ("boa noite tudo", "bem", 34),
    ("oi tudo bem", "com", 32),
    ("ola tudo bem", "com", 32),
    ("tudo bem com", "você", 34),
    ("tudo certo por", "aqui", 32),
    ("tudo otimo por", "aqui", 30),
    ("esta tudo bem", "por", 30),
    ("como voce esta", "hoje", 30),
    ("eu vou para", "casa", 28),
    ("eu vou fazer", "isso", 30),
    ("eu vou tentar", "resolver", 28),
    ("eu quero saber", "se", 30),
    ("eu preciso de", "ajuda", 30),
    ("eu tenho que", "ir", 28),
    ("eu acho que", "sim", 28),
    ("eu nao sei", "se", 30),
    ("eu nao consigo", "ver", 28),
    ("eu nao tenho", "certeza", 30),
    ("eu estou indo", "para", 28),
    ("ainda nao sei", "se", 30),
    ("ainda nao tenho", "certeza", 30),
    ("gostaria de saber", "se", 32),
    ("gostaria de confirmar", "se", 30),
    ("muito obrigado pela", "ajuda", 32),
    ("muito obrigado por", "tudo", 32),
    ("muito obrigada pela", "ajuda", 32),
    ("muito obrigada por", "tudo", 32),
    ("por favor me", "avise", 30),
    ("por gentileza me", "avise", 30),
    ("pode me ajudar", "com", 30),
    ("pode me enviar", "o", 28),
    ("se voce puder", "me", 28),
    ("se puder me", "avise", 28),
    ("fico no aguardo", "da", 30),
    ("estou a disposicao", "para", 30),
    ("a gente vai", "ver", 30),
    ("a gente pode", "combinar", 30),
    ("o que voce", "acha", 32),
    ("o que aconteceu", "com", 28),
    ("de acordo com", "o", 30),
    ("em relacao ao", "que", 28),
    ("em relacao a", "isso", 28),
    ("por causa de", "um", 26),
    ("por causa do", "problema", 26),
    ("a partir de", "amanhã", 28),
    ("ate o momento", "não", 28),
    ("mais uma vez", "obrigado", 32),
    ("qualquer coisa me", "avise", 32),
    ("qualquer duvida estou", "aqui", 30),
    ("assim que possivel", "me", 30),
    ("o mais rapido", "possível", 32),
    ("desde ja agradeco", "pela", 32),
    ("segue em anexo", "o", 32),
    ("vou dar uma", "olhada", 32),
    ("vai dar tudo", "certo", 34),
    ("nao tem problema", "algum", 28),
    ("sem nenhum problema", "pode", 26),
];

const TRIGRAMS: &[(&str, &str, u32)] = &[
    ("eu vou", "para", 30),
    ("eu vou", "fazer", 24),
    ("eu vou", "tentar", 18),
    ("eu quero", "saber", 30),
    ("eu queria", "saber", 30),
    ("eu preciso", "de", 28),
    ("eu estou", "tentando", 24),
    ("eu estou", "bem", 22),
    ("eu estava", "pensando", 24),
    ("eu tenho", "que", 30),
    ("eu acho", "que", 30),
    ("eu nao", "sei", 28),
    ("eu ja", "estou", 26),
    ("eu tambem", "acho", 26),
    ("eu posso", "ajudar", 26),
    ("eu fiz", "isso", 24),
    ("como voce", "está", 30),
    ("como vai", "você", 28),
    ("como posso", "ajudar", 30),
    ("como esta", "o", 24),
    ("voce esta", "bem", 28),
    ("voce pode", "me", 28),
    ("voce sabe", "se", 26),
    ("voce tem", "alguma", 24),
    ("voce vai", "conseguir", 24),
    ("voce quer", "que", 24),
    ("nao sei", "se", 28),
    ("nao sei", "como", 22),
    ("nao tem", "problema", 28),
    ("nao consigo", "acessar", 24),
    ("nao posso", "agora", 24),
    ("nao vou", "conseguir", 26),
    ("nao tenho", "certeza", 28),
    ("nao precisa", "se", 24),
    ("nao deu", "tempo", 28),
    ("ainda nao", "sei", 28),
    ("ainda estou", "aguardando", 24),
    ("ainda tem", "algo", 22),
    ("por favor", "me", 26),
    ("por favor", "envie", 18),
    ("por gentileza", "me", 26),
    ("por isso", "que", 26),
    ("por enquanto", "está", 26),
    ("por aqui", "está", 24),
    ("muito obrigado", "pela", 28),
    ("muito obrigado", "por", 24),
    ("muito obrigada", "pela", 28),
    ("muito obrigada", "por", 24),
    ("muito bom", "mesmo", 24),
    ("muito bem", "obrigado", 24),
    ("bom dia", "a", 18),
    ("bom dia", "todos", 16),
    ("boa tarde", "a", 18),
    ("boa noite", "a", 16),
    ("oi tudo", "bem", 30),
    ("ola tudo", "bem", 30),
    ("tudo bem", "com", 28),
    ("tudo certo", "por", 26),
    ("tudo otimo", "por", 24),
    ("esta tudo", "bem", 30),
    ("esta bem", "assim", 24),
    ("gostaria de", "saber", 30),
    ("gostaria de", "confirmar", 20),
    ("preciso de", "ajuda", 28),
    ("preciso que", "você", 28),
    ("tenho que", "ir", 26),
    ("acho que", "sim", 26),
    ("espero que", "esteja", 28),
    ("tomara que", "dê", 26),
    ("obrigado por", "tudo", 24),
    ("obrigado por", "sua", 20),
    ("obrigada por", "tudo", 24),
    ("obrigado pela", "ajuda", 28),
    ("obrigada pela", "ajuda", 28),
    ("vamos ver", "como", 24),
    ("vamos ver", "se", 20),
    ("vamos combinar", "de", 24),
    ("vamos fazer", "isso", 26),
    ("pode me", "ajudar", 30),
    ("pode ser", "que", 20),
    ("pode deixar", "comigo", 28),
    ("em contato", "comigo", 28),
    ("em anexo", "o", 26),
    ("em breve", "eu", 22),
    ("segue em", "anexo", 30),
    ("depois da", "reunião", 22),
    ("depois do", "almoço", 20),
    ("depois eu", "te", 24),
    ("a gente", "vai", 28),
    ("o que", "você", 28),
    ("e muito", "bom", 24),
    ("e possivel", "que", 26),
    ("e importante", "que", 28),
    ("e preciso", "verificar", 24),
    ("ja estou", "aqui", 26),
    ("ja fiz", "isso", 24),
    ("ja enviei", "o", 24),
    ("vou te", "avisar", 28),
    ("vou ver", "isso", 26),
    ("vou verificar", "e", 24),
    ("vou mandar", "para", 26),
    ("vou enviar", "o", 24),
    ("vai ser", "muito", 26),
    ("vai dar", "certo", 30),
    ("me avise", "quando", 28),
    ("me avisa", "quando", 28),
    ("me manda", "uma", 24),
    ("me envie", "o", 24),
    ("qualquer coisa", "me", 30),
    ("qualquer duvida", "estou", 28),
    ("fico no", "aguardo", 32),
    ("estou a", "disposição", 30),
    ("estou no", "aguardo", 28),
    ("estou indo", "para", 28),
    ("estou tentando", "resolver", 26),
    ("estou com", "um", 24),
    ("desde ja", "agradeço", 32),
    ("com certeza", "vamos", 24),
    ("sem problemas", "pode", 26),
    ("sem duvida", "alguma", 26),
    ("ate mais", "tarde", 28),
    ("ate amanha", "então", 24),
    ("ate logo", "mais", 22),
    ("se possivel", "me", 28),
    ("se puder", "me", 28),
    ("se tiver", "alguma", 28),
    ("caso precise", "de", 28),
    ("caso tenha", "alguma", 28),
    ("assim que", "possível", 30),
    ("no momento", "não", 26),
    ("na verdade", "eu", 24),
    ("alem disso", "também", 24),
    ("por exemplo", "quando", 22),
    ("ou seja", "não", 22),
    ("mais tarde", "eu", 24),
    ("mais uma", "vez", 30),
    ("mais um", "pouco", 28),
    ("hoje a", "tarde", 28),
    ("amanha de", "manhã", 28),
    ("de manha", "cedo", 26),
    ("a tarde", "eu", 22),
    ("a noite", "eu", 22),
    ("falar com", "você", 28),
    ("conversar com", "você", 28),
    ("entrar em", "contato", 30),
    ("dar uma", "olhada", 30),
    ("fazer uma", "reunião", 26),
    ("fazer um", "teste", 26),
    ("para voce", "ver", 24),
    ("para mim", "está", 26),
    ("para nos", "é", 22),
    ("com voce", "mais", 22),
    ("que voce", "está", 26),
    ("que eu", "possa", 24),
    ("que nao", "vai", 24),
    ("que esta", "acontecendo", 24),
    ("qual e", "o", 26),
    ("onde voce", "está", 28),
    ("quando voce", "puder", 28),
    ("porque eu", "preciso", 24),
];

const BIGRAMS: &[(&str, &str, u32)] = &[
    ("eu", "vou", 30),
    ("eu", "estou", 28),
    ("eu", "tenho", 26),
    ("eu", "acho", 24),
    ("eu", "preciso", 22),
    ("voce", "está", 30),
    ("voce", "pode", 24),
    ("esta", "bem", 24),
    ("esta", "tudo", 20),
    ("tudo", "bem", 30),
    ("nao", "sei", 28),
    ("nao", "tem", 24),
    ("preciso", "de", 30),
    ("gostaria", "de", 30),
    ("obrigado", "pela", 24),
    ("obrigado", "por", 24),
    ("obrigada", "pela", 24),
    ("obrigada", "por", 24),
    ("por", "favor", 30),
    ("bom", "dia", 30),
    ("boa", "tarde", 28),
    ("boa", "noite", 28),
    ("vou", "te", 26),
    ("vou", "para", 24),
    ("vai", "ser", 28),
    ("pode", "me", 28),
    ("em", "contato", 24),
    ("ate", "logo", 24),
    ("muito", "obrigado", 30),
    ("se", "possível", 24),
    ("com", "você", 24),
    ("estou", "bem", 22),
    ("tenho", "que", 26),
    ("acho", "que", 26),
    ("espero", "que", 26),
    ("vamos", "ver", 24),
    ("queria", "saber", 26),
    ("tambem", "acho", 22),
    ("ainda", "não", 24),
    ("qualquer", "coisa", 26),
    ("assim", "que", 26),
    ("depois", "da", 22),
    ("agora", "estou", 20),
    ("hoje", "estou", 20),
    ("amanha", "eu", 20),
    ("talvez", "seja", 22),
    ("claro", "que", 24),
    ("certeza", "que", 22),
    ("aguardo", "seu", 22),
    ("favor", "me", 24),
    ("gentileza", "me", 24),
];

fn fold_char(ch: char) -> char {
    spellcheck_fold_char(ch)
}

fn fold_word(word: &str) -> String {
    word.to_lowercase().chars().map(fold_char).collect()
}

fn extract_clause_context(text: &str) -> (Vec<String>, bool) {
    let cleaned: String = text
        .chars()
        .filter(|&c| !matches!(c, '\u{200B}' | '\u{200C}' | '\u{200D}' | '\u{FEFF}'))
        .collect();

    let trimmed = cleaned.trim_end_matches(|c: char| matches!(c, ' ' | '\t' | '\u{00A0}'));
    if trimmed.is_empty() {
        return (Vec::new(), false);
    }

    if let Some(last) = trimmed.chars().last() {
        if matches!(last, '.' | '!' | '?' | ';' | ':' | '…' | '\n' | '\r') {
            return (Vec::new(), false);
        }
    }

    let after_comma = trimmed.ends_with(',');

    let clause_start = trimmed
        .rfind(|c: char| matches!(c, '.' | '!' | '?' | ';' | ':' | '…' | '\n' | '\r'))
        .map(|idx| idx + trimmed[idx..].chars().next().map_or(1, char::len_utf8))
        .unwrap_or(0);

    let clause = &trimmed[clause_start..];
    let words = clause
        .split(|c: char| {
            c.is_whitespace() || matches!(c, ',' | '(' | ')' | '[' | ']' | '{' | '}' | '/')
        })
        .filter(|w| !w.is_empty())
        .map(|w| {
            let stripped = w.trim_matches(|c: char| {
                matches!(
                    c,
                    '"' | '\'' | '’' | '‘' | '«' | '»' | '-' | '_' | '–' | '—'
                )
            });
            fold_word(stripped)
        })
        .filter(|w| !w.is_empty() && w.chars().any(char::is_alphabetic))
        .collect();

    (words, after_comma)
}

fn candidate_allowed(candidate: &str, last_word_folded: &str, dict: Option<&Map<Vec<u8>>>) -> bool {
    if fold_word(candidate) == last_word_folded {
        return false;
    }
    let Some(dict) = dict else {
        return true;
    };
    dict.get(candidate.as_bytes()).is_some()
}

fn rank_matches<'a>(
    entries: &'a [(&'a str, &'a str, u32)],
    context: &str,
    last_word_folded: &str,
    dict: Option<&Map<Vec<u8>>>,
) -> Option<&'a str> {
    let mut best: Option<(&str, u32)> = None;
    for &(prefix, candidate, frequency) in entries {
        if prefix == context && candidate_allowed(candidate, last_word_folded, dict) {
            let replace = match best {
                None => true,
                Some((_, current)) => frequency > current,
            };
            if replace {
                best = Some((candidate, frequency));
            }
        }
    }
    best.map(|(candidate, _)| candidate)
}

// A busca estrita salta a própria palavra, mesmo quando também é um prefixo.
// O FST posiciona o iterador diretamente no sucessor, sem percorrer a faixa.
pub fn complete_prefix(prefix: &str, after: &str, dict: &Map<Vec<u8>>) -> Option<String> {
    if prefix.chars().count() < 2 || !after.starts_with(prefix) {
        return None;
    }
    let mut stream = dict.range().gt(after).into_stream();
    let (key, _) = stream.next()?;
    key.starts_with(prefix.as_bytes())
        .then(|| std::str::from_utf8(key).ok().map(str::to_owned))
        .flatten()
}

const EXACT_PREFIX_CANDIDATES: usize = 24;
const FOLDED_PREFIX_CANDIDATES: usize = 24;
const FUZZY_SAME_FIRST_CANDIDATES: usize = 32;
const FUZZY_NEIGHBOR_FIRST_CANDIDATES: usize = 16;
const MAX_FUZZY_VISITS: usize = 2048;

fn keyboard_neighbors(ch: char) -> &'static str {
    match ch {
        'q' => "wa",
        'w' => "qesa",
        'e' => "wrsd",
        'r' => "etdf",
        't' => "ryfg",
        'y' => "tugh",
        'u' => "yihj",
        'i' => "uojk",
        'o' => "ipkl",
        'p' => "ol",
        'a' => "qwsz",
        's' => "weadxz",
        'd' => "ersfxc",
        'f' => "rtdgcv",
        'g' => "tyfhvb",
        'h' => "yugjbn",
        'j' => "uihknm",
        'k' => "iojlm",
        'l' => "opk",
        'z' => "asx",
        'x' => "sdzc",
        'c' => "dfxv",
        'v' => "fgcb",
        'b' => "ghvn",
        'n' => "hjbm",
        'm' => "jkn",
        _ => "",
    }
}

fn first_char_pair(query: &str, candidate: &str) -> Option<(char, char)> {
    Some((
        query.chars().next().map(fold_char)?,
        candidate.chars().next().map(fold_char)?,
    ))
}

fn exact_prefix_candidates(prefix: &str, dict: &Map<Vec<u8>>) -> Vec<String> {
    let mut candidates = Vec::new();
    let mut stream = dict.range().ge(prefix).into_stream();
    while let Some((key, _)) = stream.next() {
        let Ok(word) = std::str::from_utf8(key) else {
            continue;
        };
        if !word.starts_with(prefix) {
            break;
        }
        if word != prefix {
            candidates.push(word.to_owned());
            if candidates.len() == EXACT_PREFIX_CANDIDATES {
                break;
            }
        }
    }
    candidates
}

fn folded_prefix_candidates(prefix: &str, dict: &Map<Vec<u8>>) -> Vec<String> {
    let automaton = super::spellcheck::Utf8DiacriticFoldAutomaton::new_prefix(prefix);
    let mut candidates = Vec::new();
    let mut stream = dict.search(automaton).into_stream();
    while let Some((key, _)) = stream.next() {
        if let Ok(word) = std::str::from_utf8(key) {
            if word != prefix {
                candidates.push(word.to_owned());
                if candidates.len() == FOLDED_PREFIX_CANDIDATES {
                    break;
                }
            }
        }
    }
    candidates
}

fn fuzzy_candidates(prefix: &str, max_dist: usize, dict: &Map<Vec<u8>>) -> Vec<String> {
    if max_dist == 0 {
        return Vec::new();
    }
    let automaton = Utf8DamerauLevenshtein::new(prefix, max_dist);
    let mut same_first = Vec::new();
    let mut neighbor_first = Vec::new();
    let mut visited = 0;
    let mut stream = dict.search(automaton).into_stream();
    while let Some((key, _)) = stream.next() {
        visited += 1;
        if visited > MAX_FUZZY_VISITS {
            break;
        }
        if let Ok(word) = std::str::from_utf8(key) {
            if word == prefix || word.contains('-') {
                continue;
            }
            if let Some((query_first, candidate_first)) = first_char_pair(prefix, word) {
                if query_first == candidate_first {
                    if same_first.len() < FUZZY_SAME_FIRST_CANDIDATES {
                        same_first.push(word.to_owned());
                    }
                } else if keyboard_neighbors(query_first).contains(candidate_first)
                    && neighbor_first.len() < FUZZY_NEIGHBOR_FIRST_CANDIDATES
                {
                    neighbor_first.push(word.to_owned());
                }
            }
        }
        if same_first.len() == FUZZY_SAME_FIRST_CANDIDATES
            && neighbor_first.len() == FUZZY_NEIGHBOR_FIRST_CANDIDATES
        {
            break;
        }
    }
    same_first.extend(neighbor_first);
    same_first
}

pub fn autocomplete_candidates(prefix: &str, dict: &Map<Vec<u8>>) -> Vec<String> {
    let normalized = fold_word(&prefix.to_lowercase());
    let chars = normalized.chars().count();
    if !(2..=128).contains(&chars) {
        return Vec::new();
    }

    let max_dist = if chars <= 3 {
        0
    } else if chars <= 5 {
        1
    } else {
        2
    };
    let mut candidates = exact_prefix_candidates(&prefix.to_lowercase(), dict);
    candidates.extend(folded_prefix_candidates(&normalized, dict));
    candidates.extend(fuzzy_candidates(&normalized, max_dist, dict));
    candidates.sort();
    candidates.dedup();
    candidates
}

pub fn predict_next(text: &str, dict: Option<&Map<Vec<u8>>>) -> Option<String> {
    let (words, after_comma) = extract_clause_context(text);
    if words.len() < 2 {
        return None;
    }

    let last_word = words[words.len() - 1].as_str();

    if after_comma {
        let last_two = &words[words.len() - 2..];
        let context = format!("{} {}", last_two[0], last_two[1]);
        if let Some(candidate) = rank_matches(AFTER_COMMA_TRIGRAMS, &context, last_word, dict) {
            return Some(candidate.to_string());
        }
    }

    if words.len() >= 3 {
        let last_three = &words[words.len() - 3..];
        let context = format!("{} {} {}", last_three[0], last_three[1], last_three[2]);
        if let Some(candidate) = rank_matches(FOURGRAMS, &context, last_word, dict) {
            return Some(candidate.to_string());
        }
    }

    let last_two = &words[words.len() - 2..];
    let context = format!("{} {}", last_two[0], last_two[1]);
    if let Some(candidate) = rank_matches(TRIGRAMS, &context, last_word, dict) {
        return Some(candidate.to_string());
    }

    if let Some(candidate) = rank_matches(BIGRAMS, last_word, last_word, dict) {
        return Some(candidate.to_string());
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn candidate(context: &str) -> Option<String> {
        predict_next(context, None)
    }

    fn load_real_dict() -> Map<Vec<u8>> {
        use std::io::Read;
        let compressed = std::fs::read("ext/data/pt_br.fst.gz")
            .expect("ext/data/pt_br.fst.gz deve existir no repositório");
        let mut decoder = flate2::read::GzDecoder::new(&compressed[..]);
        let mut bytes = Vec::new();
        decoder
            .read_to_end(&mut bytes)
            .expect("ext/data/pt_br.fst.gz deve ser um gzip válido");
        Map::new(bytes).expect("FST válido")
    }

    #[test]
    fn prefix_completion() {
        let dict = load_real_dict();
        for prefix in ["ca", "casa", "fantas", "testan"] {
            let word = complete_prefix(prefix, prefix, &dict).unwrap();
            assert!(word.starts_with(prefix) && word != prefix && dict.contains_key(word));
        }
        assert_eq!(complete_prefix("zzzzzz", "zzzzzz", &dict), None);
        let map = Map::from_iter([("ab", 1), ("abcdefghijklmnop", 1)]).unwrap();
        assert_eq!(
            complete_prefix("ab", "ab", &map).as_deref(),
            Some("abcdefghijklmnop")
        );
    }

    #[test]
    fn autocomplete_candidates_use_prefix_accents_and_bounded_damerau_search() {
        let dict = load_real_dict();
        for (typed, expected) in [
            ("ciosa", "coisa"),
            ("obrgado", "obrigado"),
            ("trablho", "trabalho"),
            ("informacao", "informação"),
        ] {
            assert!(
                autocomplete_candidates(typed, &dict).iter().any(|word| word == expected),
                "Esperava {expected:?} entre as sugestões para {typed:?}"
            );
        }

        for prefix in ["trab", "casa", "obrig"] {
            assert!(
                autocomplete_candidates(prefix, &dict)
                    .iter()
                    .any(|word| word.starts_with(prefix)),
                "Prefixo {prefix:?} deve produzir completações exatas"
            );
        }

        assert!(autocomplete_candidates("vasa", &dict).iter().any(|word| word == "casa"));
        assert!(!autocomplete_candidates("pasa", &dict).iter().any(|word| word == "casa"));
        assert!(autocomplete_candidates("xzzzzzz", &dict).is_empty());
        assert!(autocomplete_candidates("c", &dict).is_empty());
    }

    #[test]
    fn matches_trigrams_before_backing_off() {
        assert_eq!(candidate("Ontem eu vou"), Some("para".to_string()));
        assert_eq!(candidate("Hoje eu vou"), Some("para".to_string()));
        assert_eq!(candidate("Gosto muito obrigado"), Some("pela".to_string()));
    }

    #[test]
    fn matches_fourgrams_and_preserves_single_letter_words() {
        assert_eq!(candidate("Bom dia a "), Some("todos".to_string()));
        assert_eq!(candidate("Bom dia, "), Some("tudo".to_string()));
        assert_eq!(candidate("Bom dia, tudo "), Some("bem".to_string()));
        assert_eq!(candidate("Bom dia, tudo bem "), Some("com".to_string()));
        assert_eq!(
            candidate("Bom dia, tudo bem com "),
            Some("você".to_string())
        );
        assert_eq!(candidate("O que "), Some("você".to_string()));
        assert_eq!(candidate("O que você "), Some("acha".to_string()));
        assert_eq!(candidate("A gente "), Some("vai".to_string()));
        assert_eq!(candidate("A gente vai "), Some("ver".to_string()));
        assert_eq!(candidate("Gostaria de saber "), Some("se".to_string()));
    }

    #[test]
    fn normalizes_accents_casing_and_sentence_boundaries() {
        assert_eq!(candidate("VOCE ESTA "), Some("bem".to_string()));
        assert_eq!(candidate("Você está "), Some("bem".to_string()));
        assert_eq!(candidate("COMO VOCÊ "), Some("está".to_string()));
        assert_eq!(candidate("como voce "), Some("está".to_string()));
        assert_eq!(candidate("nao sei "), Some("se".to_string()));
        assert_eq!(candidate("NÃO SEI "), Some("se".to_string()));
        assert_eq!(candidate("desde ja "), Some("agradeço".to_string()));
        assert_eq!(candidate("Eu vou. "), None);
        assert_eq!(candidate("Eu vou\n"), None);
        assert_eq!(candidate("Tudo bem? Eu vou "), Some("para".to_string()));
    }

    #[test]
    fn falls_back_from_trigram_to_bigram() {
        assert_eq!(candidate("Eu quero"), Some("saber".to_string()));
        assert_eq!(candidate("Estou eu"), Some("vou".to_string()));
        assert_eq!(candidate("texto você está"), Some("bem".to_string()));
    }

    #[test]
    fn returns_noisy_fallback_only_when_context_is_safe() {
        assert_eq!(candidate("eu"), None);
        assert_eq!(candidate("xyz xyz"), None);
        assert_eq!(candidate("Eu vou embora"), None);
    }

    #[test]
    fn ignores_punctuation_and_ranking_is_frequency_based() {
        assert_eq!(candidate("Eu, vou"), Some("para".to_string()));
        assert_eq!(candidate("muito obrigado"), Some("pela".to_string()));
        assert_eq!(candidate("bom dia"), Some("a".to_string()));
    }

    #[test]
    fn all_ngram_candidates_exist_in_real_fst_and_never_self_repeat() {
        let dict = load_real_dict();
        for &(prefix, cand, _) in AFTER_COMMA_TRIGRAMS
            .iter()
            .chain(FOURGRAMS.iter())
            .chain(TRIGRAMS.iter())
            .chain(BIGRAMS.iter())
        {
            assert!(
                dict.get(cand.as_bytes()).is_some(),
                "Candidato {cand:?} (prefixo {prefix:?}) ausente em ext/data/pt_br.fst"
            );
            let last = prefix.split_whitespace().last().unwrap_or("");
            assert_ne!(
                fold_word(cand),
                last,
                "Auto-repetição detectada: prefixo {prefix:?} -> {cand:?}"
            );
        }

        // Verifica que aceitar sugestões seguidas a partir de frases comuns nunca entra em loop
        for seed in [
            "Bom dia ",
            "Bom dia, ",
            "Eu vou ",
            "O que ",
            "A gente ",
            "Como você ",
        ] {
            let mut text = seed.to_string();
            let mut prev = String::new();
            for _ in 0..8 {
                let Some(next) = predict_next(&text, Some(&dict)) else {
                    break;
                };
                assert_ne!(
                    fold_word(&next),
                    prev,
                    "Loop consecutivo em {text:?} -> {next:?}"
                );
                prev = fold_word(&next);
                text.push_str(&next);
                text.push(' ');
            }
        }
    }
}
