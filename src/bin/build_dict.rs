use std::collections::BTreeMap;
use std::env;
use std::fs::File;
use std::io::{BufRead, BufReader, BufWriter};

use fst::MapBuilder;
use harper_ptbr::meta::{parse_eagles_tag, parse_morphobr_tags, WordMeta};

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

fn parse_dict_line(trimmed: &str, lexicon: &mut BTreeMap<String, WordMeta>) {
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return;
    }

    // Formato XML: <w f="...">palavra</w>
    if trimmed.starts_with('<') {
        if trimmed.starts_with("<w") && trimmed.ends_with("</w>") {
            if let Some((_, after_open)) = trimmed.split_once('>') {
                if let Some((word, _)) = after_open.rsplit_once('<') {
                    let key = word.trim().to_lowercase();
                    if !key.is_empty() && !key.contains(' ') {
                        lexicon.entry(key).or_insert_with(WordMeta::empty);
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
        if !key.is_empty() {
            let meta = parse_morphobr_tags(tab_parts[1].trim());
            *lexicon.entry(key).or_insert_with(WordMeta::empty) |= meta;
        }
    } else if tab_parts.len() >= 3 {
        // Formato LanguageTool tab: surface\tlemma\tEAGLES_TAG
        let key = tab_parts[0].trim().to_lowercase();
        if !key.is_empty() {
            let meta = parse_eagles_tag(tab_parts[2].trim());
            *lexicon.entry(key).or_insert_with(WordMeta::empty) |= meta;
        }
    } else if !trimmed.contains('\t') {
        if let Some((word_part, rhs)) = trimmed.split_once('=') {
            // Formato src-dict do LanguageTool: fazer=V;model:fazer;src: LT;
            let key = word_part.trim().to_lowercase();
            let tag = rhs.split(';').next().unwrap_or("").trim();
            if !key.is_empty() && !tag.is_empty() {
                let mut meta = parse_eagles_tag(tag);
                if tag == "V"
                    || tag.starts_with("VMN")
                    || tag.starts_with("VSN")
                    || tag.starts_with("VAN")
                {
                    meta |= WordMeta::VERBO | WordMeta::INFINITIVO;
                }
                *lexicon.entry(key).or_insert_with(WordMeta::empty) |= meta;
            }
        } else if !trimmed.contains(' ') && !trimmed.starts_with(|c: char| c.is_ascii_digit()) {
            // Listas simples / hunspell .dic (ex.: guarda-chuva/N)
            let clean = trimmed.split('/').next().unwrap_or("").trim().to_lowercase();
            if is_valid_simple_word(&clean) {
                lexicon.entry(clean).or_insert_with(WordMeta::empty);
            }
        } else {
            // Formato FreeLing espaço: surface lemma1 TAG1 [lemma2 TAG2 ...]
            let ws_parts: Vec<&str> = trimmed.split_whitespace().collect();
            if ws_parts.len() >= 3 && (ws_parts.len() - 1) % 2 == 0 {
                let key = ws_parts[0].to_lowercase();
                if !key.is_empty() {
                    let entry = lexicon.entry(key).or_insert_with(WordMeta::empty);
                    for pair in ws_parts[1..].chunks(2) {
                        *entry |= parse_eagles_tag(pair[1]);
                    }
                }
            }
        }
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = env::args().collect();
    if args.len() < 3 {
        eprintln!("Uso: cargo run --release --bin build_dict -- <saida.fst> <arquivo1> [arquivo2 ...]");
        std::process::exit(1);
    }

    let output_path = &args[1];
    let mut lexicon: BTreeMap<String, WordMeta> = BTreeMap::new();
    seed_closed_classes(&mut lexicon);

    for input_path in &args[2..] {
        let file = File::open(input_path)?;
        let mut reader = BufReader::new(file);
        let mut raw = Vec::new();

        while reader.read_until(b'\n', &mut raw)? > 0 {
            let line = decode_line(&raw);
            raw.clear();
            parse_dict_line(line.trim(), &mut lexicon);
        }
        println!("Carregado: {input_path}");
    }

    let out_file = BufWriter::new(File::create(output_path)?);
    let mut builder = MapBuilder::new(out_file)?;
    for (word, meta) in &lexicon {
        builder.insert(word.as_bytes(), meta.bits())?;
    }
    builder.finish()?;

    println!("FST gerado em {output_path} com {} formas únicas.", lexicon.len());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tab_formats_even_if_equal_sign_is_present() {
        let mut lex = BTreeMap::new();
        parse_dict_line("fazer\tfazer\tVMN0000", &mut lex);
        parse_dict_line("a=b\ta=b\tNCMS000", &mut lex);
        parse_dict_line("carros\tcarro+N+M+PL", &mut lex);
        parse_dict_line("cantar=V;model:cantar;src:LT;", &mut lex);

        assert!(lex.get("fazer").unwrap().contains(WordMeta::VERBO | WordMeta::INFINITIVO));
        assert!(lex.get("a=b").unwrap().contains(WordMeta::SUBSTANTIVO | WordMeta::MASCULINO));
        assert!(lex.get("carros").unwrap().contains(WordMeta::SUBSTANTIVO | WordMeta::PLURAL));
        assert!(lex.get("cantar").unwrap().contains(WordMeta::VERBO | WordMeta::INFINITIVO));
    }

    #[test]
    fn rejects_invalid_hyphen_only_or_edge_hyphen_words() {
        let mut lex = BTreeMap::new();
        parse_dict_line("--", &mut lex);
        parse_dict_line("-abc", &mut lex);
        parse_dict_line("abc-", &mut lex);
        parse_dict_line("guarda--chuva", &mut lex);
        parse_dict_line("guarda-chuva/N", &mut lex);

        assert!(!lex.contains_key("--"));
        assert!(!lex.contains_key("-abc"));
        assert!(!lex.contains_key("abc-"));
        assert!(!lex.contains_key("guarda--chuva"));
        assert!(lex.contains_key("guarda-chuva"));
    }
}