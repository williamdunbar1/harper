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

impl WordMeta {
    /// Quantiza `WordMeta` em 16 classes equivalentes (`0..=15`) para maximizar o
    /// compartilhamento de sufixos na FST preservando 100% das distinções usadas em runtime.
    pub fn to_fst_code(self) -> u64 {
        if self.is_empty() {
            return 0;
        }
        let has_n = self.contains(WordMeta::SUBSTANTIVO);
        let has_a = self.contains(WordMeta::ADJETIVO);
        let has_v = self.contains(WordMeta::VERBO);
        let has_adv = self.contains(WordMeta::ADVERBIO);
        let has_prep = self.contains(WordMeta::PREPOSICAO);
        let has_m = self.contains(WordMeta::MASCULINO);
        let has_f = self.contains(WordMeta::FEMININO);
        let has_sg = self.contains(WordMeta::SINGULAR);
        let has_pl = self.contains(WordMeta::PLURAL);
        let has_inf = self.contains(WordMeta::INFINITIVO);

        if has_v && has_inf {
            return if has_f { 3 } else { 2 };
        }
        if has_n && !has_v && !has_adv && !has_prep {
            return match (has_m, has_f, has_sg, has_pl) {
                (true, false, true, false) => 4,
                (true, false, false, true) => 5,
                (false, true, true, false) => 6,
                (false, true, false, true) => 7,
                (true, false, _, _) => 8,
                (false, true, _, _) => 9,
                (_, _, true, false) => 10,
                (_, _, false, true) => 11,
                _ => 12,
            };
        }
        if has_a && has_f && !has_n {
            return 13;
        }
        if has_n {
            if has_pl && !has_sg {
                return 14;
            }
            if has_sg && !has_pl {
                return 15;
            }
        }
        1
    }

    /// Decodifica valores quantizados (`0..=15`) ou bitflags legados (`> 15`) da FST.
    pub fn from_fst_value(val: u64) -> Self {
        match val {
            0 => WordMeta::empty(),
            1 => WordMeta::ADVERBIO,
            2 => WordMeta::VERBO | WordMeta::INFINITIVO,
            3 => WordMeta::VERBO | WordMeta::INFINITIVO | WordMeta::FEMININO,
            4 => WordMeta::SUBSTANTIVO | WordMeta::MASCULINO | WordMeta::SINGULAR,
            5 => WordMeta::SUBSTANTIVO | WordMeta::MASCULINO | WordMeta::PLURAL,
            6 => WordMeta::SUBSTANTIVO | WordMeta::FEMININO | WordMeta::SINGULAR,
            7 => WordMeta::SUBSTANTIVO | WordMeta::FEMININO | WordMeta::PLURAL,
            8 => {
                WordMeta::SUBSTANTIVO
                    | WordMeta::MASCULINO
                    | WordMeta::SINGULAR
                    | WordMeta::PLURAL
            }
            9 => {
                WordMeta::SUBSTANTIVO
                    | WordMeta::FEMININO
                    | WordMeta::SINGULAR
                    | WordMeta::PLURAL
            }
            10 => {
                WordMeta::SUBSTANTIVO
                    | WordMeta::MASCULINO
                    | WordMeta::FEMININO
                    | WordMeta::SINGULAR
            }
            11 => {
                WordMeta::SUBSTANTIVO
                    | WordMeta::MASCULINO
                    | WordMeta::FEMININO
                    | WordMeta::PLURAL
            }
            12 => {
                WordMeta::SUBSTANTIVO
                    | WordMeta::MASCULINO
                    | WordMeta::FEMININO
                    | WordMeta::SINGULAR
                    | WordMeta::PLURAL
            }
            13 => WordMeta::ADJETIVO | WordMeta::FEMININO,
            14 => WordMeta::SUBSTANTIVO | WordMeta::VERBO | WordMeta::PLURAL,
            15 => WordMeta::SUBSTANTIVO | WordMeta::VERBO | WordMeta::SINGULAR,
            legacy => WordMeta::from_bits_truncate(legacy),
        }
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

    #[test]
    fn quantizes_and_decodes_all_runtime_equivalence_classes() {
        assert_eq!(WordMeta::empty().to_fst_code(), 0);
        assert_eq!(WordMeta::from_fst_value(0), WordMeta::empty());

        let inf = WordMeta::VERBO | WordMeta::INFINITIVO | WordMeta::PESSOA_1;
        let inf_dec = WordMeta::from_fst_value(inf.to_fst_code());
        assert!(inf_dec.contains(WordMeta::VERBO | WordMeta::INFINITIVO));
        assert!(!inf_dec.contains(WordMeta::FEMININO));

        let masc_sg = WordMeta::SUBSTANTIVO | WordMeta::MASCULINO | WordMeta::SINGULAR;
        assert_eq!(WordMeta::from_fst_value(masc_sg.to_fst_code()), masc_sg);

        let fem_pl = WordMeta::SUBSTANTIVO | WordMeta::FEMININO | WordMeta::PLURAL;
        assert_eq!(WordMeta::from_fst_value(fem_pl.to_fst_code()), fem_pl);

        let masc_inv = WordMeta::SUBSTANTIVO | WordMeta::MASCULINO | WordMeta::SINGULAR | WordMeta::PLURAL;
        assert_eq!(WordMeta::from_fst_value(masc_inv.to_fst_code()), masc_inv);

        let fem_adj = WordMeta::ADJETIVO | WordMeta::FEMININO | WordMeta::SINGULAR;
        let fem_adj_dec = WordMeta::from_fst_value(fem_adj.to_fst_code());
        assert!(fem_adj_dec.contains(WordMeta::ADJETIVO | WordMeta::FEMININO));
        assert!(!fem_adj_dec.contains(WordMeta::SUBSTANTIVO));

        // Retrocompatibilidade com bitflags legados > 15 usados em testes
        assert_eq!(WordMeta::from_fst_value(masc_sg.bits()), masc_sg);
    }
}