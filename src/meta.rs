use bitflags::bitflags;

bitflags! {
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub struct WordMeta: u64 {
        // Classes gramaticais
        const SUBSTANTIVO = 1 << 0;
        const ADJETIVO    = 1 << 1;
        const VERBO       = 1 << 2;
        const ARTIGO      = 1 << 3;
        const PREPOSICAO  = 1 << 4;
        const PRONOME     = 1 << 5;
        const ADVERBIO    = 1 << 6;

        // Gênero e número
        const MASCULINO   = 1 << 10;
        const FEMININO    = 1 << 11;
        const SINGULAR    = 1 << 12;
        const PLURAL      = 1 << 13;

        // Flexão verbal básica
        const INFINITIVO  = 1 << 16;
        const PESSOA_1    = 1 << 17;
        const PESSOA_3    = 1 << 18;
    }
}

/// Converte etiquetas do formato MorphoBr (ex.: "carro+N+M+SG" ou "fazer+V+INF") em bitflags.
pub fn parse_morphobr_tags(analysis: &str) -> WordMeta {
    let mut meta = WordMeta::empty();

    for tag in analysis.split('+').skip(1) {
        match tag {
            "N" => meta |= WordMeta::SUBSTANTIVO,
            "A" => meta |= WordMeta::ADJETIVO,
            "V" => meta |= WordMeta::VERBO,
            "ADV" => meta |= WordMeta::ADVERBIO,
            "ART" => meta |= WordMeta::ARTIGO,
            "PREP" => meta |= WordMeta::PREPOSICAO,
            "PRO" => meta |= WordMeta::PRONOME,
            "M" => meta |= WordMeta::MASCULINO,
            "F" => meta |= WordMeta::FEMININO,
            "SG" => meta |= WordMeta::SINGULAR,
            "PL" => meta |= WordMeta::PLURAL,
            "INF" => meta |= WordMeta::INFINITIVO,
            "1" => meta |= WordMeta::PESSOA_1,
            "3" => meta |= WordMeta::PESSOA_3,
            _ => {}
        }
    }

    meta
}

/// Converte etiquetas no padrão EAGLES (LanguageTool / FreeLing), ex.: "VMN0000", "NCMS000".
pub fn parse_eagles_tag(tag: &str) -> WordMeta {
    let mut meta = WordMeta::empty();

    for part in tag.split('+') {
        let bytes = part.as_bytes();
        if bytes.is_empty() {
            continue;
        }

        match bytes[0] {
            b'N' => {
                meta |= WordMeta::SUBSTANTIVO;
                if let Some(&g) = bytes.get(2) {
                    match g {
                        b'M' => meta |= WordMeta::MASCULINO,
                        b'F' => meta |= WordMeta::FEMININO,
                        b'C' => meta |= WordMeta::MASCULINO | WordMeta::FEMININO,
                        _ => {}
                    }
                }
                if let Some(&n) = bytes.get(3) {
                    match n {
                        b'S' => meta |= WordMeta::SINGULAR,
                        b'P' => meta |= WordMeta::PLURAL,
                        b'N' => meta |= WordMeta::SINGULAR | WordMeta::PLURAL,
                        _ => {}
                    }
                }
            }
            b'V' => {
                meta |= WordMeta::VERBO;
                if bytes.get(2) == Some(&b'N') {
                    meta |= WordMeta::INFINITIVO;
                }
                if let Some(&p) = bytes.get(4) {
                    match p {
                        b'1' => meta |= WordMeta::PESSOA_1,
                        b'3' => meta |= WordMeta::PESSOA_3,
                        _ => {}
                    }
                }
                if let Some(&n) = bytes.get(5) {
                    match n {
                        b'S' => meta |= WordMeta::SINGULAR,
                        b'P' => meta |= WordMeta::PLURAL,
                        _ => {}
                    }
                }
            }
            b'A' => {
                meta |= WordMeta::ADJETIVO;
                if let Some(&g) = bytes.get(3) {
                    match g {
                        b'M' => meta |= WordMeta::MASCULINO,
                        b'F' => meta |= WordMeta::FEMININO,
                        b'C' => meta |= WordMeta::MASCULINO | WordMeta::FEMININO,
                        _ => {}
                    }
                }
                if let Some(&n) = bytes.get(4) {
                    match n {
                        b'S' => meta |= WordMeta::SINGULAR,
                        b'P' => meta |= WordMeta::PLURAL,
                        b'N' => meta |= WordMeta::SINGULAR | WordMeta::PLURAL,
                        _ => {}
                    }
                }
            }
            b'D' => {
                if matches!(bytes.get(1), Some(b'A') | Some(b'I')) {
                    meta |= WordMeta::ARTIGO;
                }
                if let Some(&g) = bytes.get(3) {
                    match g {
                        b'M' => meta |= WordMeta::MASCULINO,
                        b'F' => meta |= WordMeta::FEMININO,
                        b'C' => meta |= WordMeta::MASCULINO | WordMeta::FEMININO,
                        _ => {}
                    }
                }
                if let Some(&n) = bytes.get(4) {
                    match n {
                        b'S' => meta |= WordMeta::SINGULAR,
                        b'P' => meta |= WordMeta::PLURAL,
                        b'N' => meta |= WordMeta::SINGULAR | WordMeta::PLURAL,
                        _ => {}
                    }
                }
            }
            b'P' => {
                meta |= WordMeta::PRONOME;
                if let Some(&p) = bytes.get(2) {
                    match p {
                        b'1' => meta |= WordMeta::PESSOA_1,
                        b'3' => meta |= WordMeta::PESSOA_3,
                        _ => {}
                    }
                }
                if let Some(&g) = bytes.get(3) {
                    match g {
                        b'M' => meta |= WordMeta::MASCULINO,
                        b'F' => meta |= WordMeta::FEMININO,
                        b'C' => meta |= WordMeta::MASCULINO | WordMeta::FEMININO,
                        _ => {}
                    }
                }
                if let Some(&n) = bytes.get(4) {
                    match n {
                        b'S' => meta |= WordMeta::SINGULAR,
                        b'P' => meta |= WordMeta::PLURAL,
                        b'N' => meta |= WordMeta::SINGULAR | WordMeta::PLURAL,
                        _ => {}
                    }
                }
            }
            b'R' => meta |= WordMeta::ADVERBIO,
            b'S' => meta |= WordMeta::PREPOSICAO,
            _ => {}
        }
    }

    meta
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_morphobr_tags() {
        assert_eq!(
            parse_morphobr_tags("carro+N+M+SG"),
            WordMeta::SUBSTANTIVO | WordMeta::MASCULINO | WordMeta::SINGULAR
        );
        assert_eq!(
            parse_morphobr_tags("fazer+V+INF+1+PL"),
            WordMeta::VERBO | WordMeta::INFINITIVO | WordMeta::PESSOA_1 | WordMeta::PLURAL
        );
    }

    #[test]
    fn parses_eagles_tags() {
        assert_eq!(
            parse_eagles_tag("NCMS000"),
            WordMeta::SUBSTANTIVO | WordMeta::MASCULINO | WordMeta::SINGULAR
        );
        assert_eq!(
            parse_eagles_tag("VMN0000"),
            WordMeta::VERBO | WordMeta::INFINITIVO
        );
        assert_eq!(
            parse_eagles_tag("DA0FP0"),
            WordMeta::ARTIGO | WordMeta::FEMININO | WordMeta::PLURAL
        );
        assert_eq!(
            parse_eagles_tag("SPS00+DA0FS0"),
            WordMeta::PREPOSICAO | WordMeta::ARTIGO | WordMeta::FEMININO | WordMeta::SINGULAR
        );
    }
}