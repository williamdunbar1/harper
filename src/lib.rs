pub mod linters;
pub mod meta;
pub mod spellcheck;
pub mod tokenizer;

use fst::Map;
use wasm_bindgen::prelude::*;

use crate::linters::{
    CapitalizacaoInicioFrase, ConcordanciaNominal, ConcordanciaVerbal, CraseRules, Lint, Linter,
    PalavraDuplicada, ParonimosEExpressoes, PontuacaoEEspacos, PorquesRules,
};
use crate::spellcheck::check_spelling;
use crate::tokenizer::tokenize;

pub struct Engine {
    dict: Map<Vec<u8>>,
}

impl Engine {
    pub fn from_fst_bytes(bytes: Vec<u8>) -> Result<Self, String> {
        let dict = Map::new(bytes).map_err(|e| format!("Falha ao carregar FST: {e}"))?;
        Ok(Self { dict })
    }

    pub fn analyze(&self, text: &str) -> Vec<Lint> {
        let tokens = tokenize(text, &self.dict);
        let rules: Vec<Box<dyn Linter>> = vec![
            Box::new(PalavraDuplicada),
            Box::new(CraseRules),
            Box::new(PorquesRules),
            Box::new(ConcordanciaNominal),
            Box::new(ConcordanciaVerbal),
            Box::new(ParonimosEExpressoes),
            Box::new(PontuacaoEEspacos),
            Box::new(CapitalizacaoInicioFrase),
        ];

        let mut lints = Vec::new();
        for rule in rules {
            lints.extend(rule.lint(&tokens));
        }

        let skip_spelling = [
            "náo", "concerteza", "derrepente", "porisso", "apartir", "seje", "esteje",
            "truxe", "fasso", "embaxo", "encima", "menas",
        ];
        lints.extend(check_spelling(&tokens, &self.dict, &skip_spelling));

        let other_spans: Vec<(usize, usize)> = lints
            .iter()
            .filter(|l| l.rule != "capitalizacao_frase")
            .map(|l| (l.span.start, l.span.end))
            .collect();

        lints.retain(|l| {
            l.rule != "capitalizacao_frase"
                || !other_spans
                    .iter()
                    .any(|&(s, e)| s == l.span.start && e == l.span.end)
        });

        lints.sort_by_key(|l| (l.span.start, l.span.end));
        lints
    }
}

#[wasm_bindgen]
pub struct HarperPtBr {
    engine: Engine,
}

#[wasm_bindgen]
impl HarperPtBr {
    #[wasm_bindgen(constructor)]
    pub fn new(fst_bytes: &[u8]) -> Result<HarperPtBr, JsValue> {
        let engine = Engine::from_fst_bytes(fst_bytes.to_vec())
            .map_err(|e| JsValue::from_str(&e))?;
        Ok(Self { engine })
    }

    pub fn check(&self, text: &str) -> Result<JsValue, JsValue> {
        let lints = self.engine.analyze(text);
        serde_wasm_bindgen::to_value(&lints).map_err(|e| JsValue::from_str(&e.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn load_real_engine() -> Engine {
        let bytes = std::fs::read("ext/data/pt_br.fst")
            .expect("ext/data/pt_br.fst deve existir no repositório");
        Engine::from_fst_bytes(bytes).expect("FST válido")
    }

    #[test]
    fn real_dict_valid_portuguese_sentences_produce_zero_lints() {
        let eng = load_real_engine();
        let valid_sentences = [
            "Bom dia, tudo bem com você?",
            "Por que ",
            "Para nós está ótimo.",
            "Para eles é fácil.",
            "Com eles vai ficar bom.",
            "Eles haviam chegado cedo.",
            "Mais uma vez obrigado.",
            "Mais um detalhe importante.",
            "Onde foi a reunião?",
            "Onde vai ser o evento?",
            "De hoje a 2 dias viajamos.",
            "Acesse google.com ou teste@gmail.com hoje.",
            "Sim\nSim",
            "Eu\nVai dar certo.",
            "Porque eu quis\nVocê vai?",
            "Olá\n!",
        ];

        for sentence in valid_sentences {
            let lints = eng.analyze(sentence);
            assert!(
                lints.is_empty(),
                "Esperava 0 lints para {:?}, obteve: {:?}",
                sentence,
                lints
            );
        }

        let cross_line = eng.analyze("Eu\nvai dar certo.");
        assert_eq!(cross_line.len(), 1);
        assert_eq!(cross_line[0].rule, "capitalizacao_frase");
    }

    #[test]
    fn real_dict_detects_real_errors_without_duplicates() {
        let eng = load_real_engine();

        let nao = eng.analyze("náo");
        assert_eq!(nao.len(), 1);
        assert_eq!(nao[0].rule, "paronimos");
        assert_eq!(nao[0].suggestions, vec!["Não"]);

        let q = eng.analyze("porque voce foi?");
        assert_eq!(q.len(), 2);
        assert_eq!(q[0].rule, "porques");
        assert_eq!(q[0].suggestions, vec!["Por que"]);
        assert_eq!(q[1].rule, "ortografia");
        assert_eq!(q[1].suggestions, vec!["você"]);

        let t10 = eng.analyze("Fazem 10 anos.");
        assert_eq!(t10.len(), 1);
        assert_eq!(t10[0].rule, "concordancia_verbal");
        assert_eq!(t10[0].suggestions, vec!["Faz"]);

        let a10 = eng.analyze("a 10 anos");
        assert_eq!(a10.len(), 1);
        assert_eq!(a10[0].rule, "paronimos");
        assert_eq!(a10[0].suggestions, vec!["Há"]);
    }
}