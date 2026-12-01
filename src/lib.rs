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
            "concerteza", "derrepente", "porisso", "apartir", "seje", "esteje",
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