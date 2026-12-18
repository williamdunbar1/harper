pub mod linters;
pub mod meta;
pub mod predict;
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
            Box::new(ConcordanciaVerbal),
            Box::new(ParonimosEExpressoes),
            Box::new(PontuacaoEEspacos),
            Box::new(CapitalizacaoInicioFrase),
        ];

        let mut lints = Vec::new();
        for rule in rules {
            lints.extend(rule.lint(&tokens));
        }
        lints.extend(ConcordanciaNominal.lint_with_dict(&tokens, Some(&self.dict)));

        let skip_spelling = [
            "náo", "concerteza", "derrepente", "porisso", "apartir", "seje", "esteje",
            "truxe", "fasso", "embaxo", "encima", "menas",
        ];
        lints.extend(check_spelling(&tokens, &self.dict, &skip_spelling));

        let other_spans: Vec<(usize, usize)> = lints
            .iter()
            .filter(|l| l.rule != "capitalizacao_frase" && !l.suggestions.is_empty())
            .map(|l| (l.span.start, l.span.end))
            .collect();

        lints.retain(|l| {
            l.rule != "capitalizacao_frase"
                || !other_spans
                    .iter()
                    .any(|&(s, e)| s <= l.span.start && l.span.end <= e)
        });

        lints.sort_by_key(|l| (l.span.start, l.span.end));
        lints
    }

    pub fn predict_next(&self, text: &str) -> Option<String> {
        predict::predict_next(text, Some(&self.dict))
    }

    pub fn autocomplete_candidates(&self, prefix: &str) -> Vec<String> {
        predict::autocomplete_candidates(prefix, &self.dict)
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

    pub fn complete_prefix(&self, prefix: &str, after: &str) -> Option<String> {
        predict::complete_prefix(prefix, after, &self.engine.dict)
    }

    pub fn autocomplete_candidates(&self, prefix: &str) -> Vec<String> {
        self.engine.autocomplete_candidates(prefix)
    }

    pub fn known_word(&self, word: &str) -> bool {
        self.engine.dict.contains_key(word)
    }

    pub fn check(&self, text: &str) -> Result<JsValue, JsValue> {
        let lints = self.engine.analyze(text);
        serde_wasm_bindgen::to_value(&lints).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    pub fn predict_next(&self, text: &str) -> Option<String> {
        self.engine.predict_next(text)
    }
}

#[cfg(test)]
mod tests {
    use std::io::Read;

    use flate2::read::GzDecoder;

    use super::*;

    fn load_real_engine() -> Engine {
        let compressed = std::fs::read("ext/data/pt_br.fst.gz")
            .expect("ext/data/pt_br.fst.gz deve existir no repositório");
        let mut decoder = GzDecoder::new(&compressed[..]);
        let mut bytes = Vec::new();
        decoder
            .read_to_end(&mut bytes)
            .expect("ext/data/pt_br.fst.gz deve ser um gzip válido");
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

    #[test]
    fn real_dict_smart_ptbr_spelling_and_zero_false_positives() {
        let eng = load_real_engine();

        let accent_cases = [
            ("informacao", "Informação"),
            ("solucao", "Solução"),
            ("necessario", "Necessário"),
            ("disponivel", "Disponível"),
            ("horario", "Horário"),
            ("relatorio", "Relatório"),
            ("configuracao", "Configuração"),
            ("usuario", "Usuário"),
            ("codigo", "Código"),
            ("numero", "Número"),
            ("pagina", "Página"),
            ("proximo", "Próximo"),
            ("nao", "Não"),
            ("voce", "Você"),
            ("tambem", "Também"),
            ("comunicacao", "Comunicação"),
            ("eletronico", "Eletrônico"),
            ("economico", "Econômico"),
            ("onibus", "Ônibus"),
            ("mes", "Mês"),
            ("tres", "Três"),
            ("acao", "Ação"),
        ];
        for (input, expected) in accent_cases {
            let lints = eng.analyze(input);
            assert_eq!(
                lints.len(),
                1,
                "Esperava 1 lint para {input:?}, obteve: {lints:?}"
            );
            assert_eq!(lints[0].rule, "ortografia");
            assert_eq!(
                lints[0].suggestions.first().map(String::as_str),
                Some(expected),
                "Esperava {expected:?} para {input:?}, obteve: {:?}",
                lints[0].suggestions
            );
        }

        let typo_cases = [
            ("poruqe", "Porque"),
            ("qeu", "Que"),
            ("naõ", "Não"),
            ("fzaer", "Fazer"),
            ("agroa", "Agora"),
            ("obirgado", "Obrigado"),
            ("pessao", "Pessoa"),
            ("tduo", "Tudo"),
            ("ocnseguir", "Conseguir"),
            ("tambme", "Também"),
            ("vcoe", "Você"),
            ("trabaloh", "Trabalho"),
            ("sisetma", "Sistema"),
            ("mesnagem", "Mensagem"),
            ("improtante", "Importante"),
            ("muitoo", "Muito"),
            ("muuuuito", "Muito"),
            ("passsar", "Passar"),
            ("naooo", "Não"),
            ("tudooo", "Tudo"),
            ("oiii", "Oi"),
            ("quee", "Que"),
            ("obrigadoo", "Obrigado"),
            ("certooo", "Certo"),
            ("beem", "Bem"),
            ("siim", "Sim"),
            ("geito", "Jeito"),
            ("enchergar", "Enxergar"),
            ("pesoa", "Pessoa"),
            ("conciderar", "Considerar"),
            ("exceçao", "Exceção"),
            ("exeção", "Exceção"),
            ("execao", "Exceção"),
            ("caza", "Casa"),
            ("mecher", "Mexer"),
            ("xave", "Chave"),
            ("xegar", "Chegar"),
            ("tanbem", "Também"),
            ("analizar", "Analisar"),
            ("atrazar", "Atrasar"),
            ("suceso", "Sucesso"),
            ("proceso", "Processo"),
            ("erado", "Errado"),
            ("corer", "Correr"),
            ("oje", "Hoje"),
            ("omem", "Homem"),
            ("onesto", "Honesto"),
            ("estam", "Estão"),
            ("fizerão", "Fizeram"),
            ("enpresa", "Empresa"),
            ("bunito", "Bonito"),
        ];
        let mut failures = Vec::new();
        for (input, expected) in typo_cases {
            let lints = eng.analyze(input);
            if lints.len() != 1 || lints[0].rule != "ortografia" || lints[0].suggestions.first().map(String::as_str) != Some(expected) {
                failures.push(format!("{input:?} -> esperado {expected:?}, obteve {lints:?}"));
            }
        }
        assert!(failures.is_empty(), "Falhas:\n{}", failures.join("\n"));

        let inpresa_lints = eng.analyze("inpresa");
        assert_eq!(inpresa_lints.len(), 1);
        assert!(inpresa_lints[0].suggestions.iter().any(|s| s == "Empresa"));

        let valid_words = [
            "Pais", "Esta", "Como", "Para", "Pelo", "Sabia", "Secretaria", "Analise",
            "Pratica", "Publico", "Duvida", "Copia", "Seria", "Pode",
        ];
        for word in valid_words {
            let lints = eng.analyze(word);
            assert!(
                lints.is_empty(),
                "Falso positivo para palavra válida {word:?}: {lints:?}"
            );
        }
    }

    #[test]
    fn spelling_suggestions_respect_ter_que_and_keep_confident_fixes() {
        let eng = load_real_engine();

        let ambiguous = eng.analyze("Vou ter que reinfica");
        assert_eq!(ambiguous.len(), 1);
        assert_eq!(ambiguous[0].rule, "ortografia");
        assert!(
            ambiguous[0].suggestions.is_empty(),
            "Candidatos sem evidência de infinitivo não devem ser sugeridos: {:?}",
            ambiguous[0].suggestions
        );

        let contextual_typo = eng.analyze("Vou ter que fzaer");
        assert_eq!(contextual_typo.len(), 1);
        assert_eq!(contextual_typo[0].suggestions, vec!["fazer"]);

        let transposition = eng.analyze("agroa");
        assert_eq!(
            transposition[0].suggestions.first().map(String::as_str),
            Some("Agora")
        );

        let context_incompatible_accent = eng.analyze("Vou ter que informacao");
        assert_eq!(context_incompatible_accent.len(), 1);
        assert!(context_incompatible_accent[0].suggestions.is_empty());

        let missing_accent = eng.analyze("informacao");
        assert_eq!(missing_accent[0].suggestions, vec!["Informação"]);
    }

    #[test]
    fn real_dict_nominal_agreement_suggestions_and_guards() {
        let eng = load_real_engine();

        let a_carro = eng.analyze("a carro");
        assert_eq!(a_carro.len(), 1);
        assert_eq!(a_carro[0].rule, "concordancia_nominal");
        assert_eq!(a_carro[0].suggestions, vec!["O carro"]);

        let vi_a_carro = eng.analyze("Vi a carro");
        assert_eq!(vi_a_carro.len(), 1);
        assert_eq!(vi_a_carro[0].suggestions, vec!["o carro"]);

        let um_casa = eng.analyze("um casa");
        assert_eq!(um_casa.len(), 1);
        assert_eq!(um_casa[0].suggestions, vec!["Uma casa"]);

        let os_casa = eng.analyze("os casa");
        assert_eq!(os_casa.len(), 1);
        assert_eq!(os_casa[0].suggestions, vec!["As casas", "A casa"]);

        let as_problema = eng.analyze("as problema");
        assert_eq!(as_problema.len(), 1);
        assert_eq!(as_problema[0].suggestions, vec!["Os problemas", "O problema"]);

        let o_carros = eng.analyze("o carros");
        assert_eq!(o_carros.len(), 1);
        assert_eq!(o_carros[0].suggestions, vec!["Os carros", "O carro"]);

        let valid_phrases = [
            "As casas",
            "O coração",
            "O animal",
            "O cliente",
            "O ônibus",
            "Os ônibus",
            "O lápis",
            "Os lápis",
            "Vou a pé.",
            "Pagar a prazo.",
            "Chegar a tempo.",
            "Dia a dia.",
            "A princípio.",
            "Acesso a dados.",
        ];
        for phrase in valid_phrases {
            let lints = eng.analyze(phrase);
            assert!(
                lints.is_empty(),
                "Falso positivo em {phrase:?}: {lints:?}"
            );
        }
    }

    #[test]
    fn real_dict_enriched_ptbr_coverage_accepts_newly_added_forms() {
        let eng = load_real_engine();

        // Conjugações verbais, plurais/femininos, diminutivos/aumentativos, pós-acordo 2009,
        // vocabulário moderno e ênclises/mesóclises antes ausentes da FST
        let valid_sentences = [
            "Eu compartilhei, atualizei, agendei e cadastrei tudo ontem.",
            "Nós agendamos, cadastramos, mantivemos e manteremos o combinado.",
            "Se obtivéssemos o retorno, contivemos, retivemos e detivemos o erro.",
            "Digitalizei, automatizei, otimizei, personalizei e sincronizei o painel.",
            "Desbloqueei, reembolsei, encaminhei, finalizei, disponibilizei, providenciei e solucionei.",
            "Eles leem e creem na ideia da assembleia, e eu abençoo e perdoo o voo.",
            "As desenvolvedoras e programadoras são cidadãs brasileiras e alemãs.",
            "Espere um minutinho, um pouquinho e tome um cafezinho rapidinho, amigão!",
            "Obrigadão pelo tempão no calorão, vamos ao hortifrúti de micro-ondas.",
            "Lembre-se de fazê-lo, ajudá-lo, enviá-lo e torná-lo mais simples.",
            "Reunimo-nos para pô-lo em prática; dir-se-ia que far-se-á o possível.",
            "Dar-te-ei a resposta pelo smartphone ou no podcast de streaming e delivery.",
            "Usei o aplicativo para pagar o boleto no Pix com cibersegurança.",
            "O influencer divulgou os podcasts e os aplicativos com hifens e hífens.",
        ];

        for sentence in valid_sentences {
            let lints = eng.analyze(sentence);
            assert!(
                lints.is_empty(),
                "Falso positivo em frase PT-BR válida {sentence:?}: {lints:?}"
            );
        }

        // Infinitivos modernos também recebem metadado VERBO|INFINITIVO após "ter que"
        let ter_que_modern = eng.analyze("Vou ter que compartilahr");
        assert_eq!(ter_que_modern.len(), 1);
        assert_eq!(ter_que_modern[0].rule, "ortografia");
        assert_eq!(
            ter_que_modern[0].suggestions.first().map(String::as_str),
            Some("compartilhar")
        );
    }

    #[test]
    fn real_dict_enriched_preserves_precision_on_common_ptbr_misspellings_and_prediction() {
        let eng = load_real_engine();

        let spelling_errors = [
            ("informacao", "Informação"),
            ("excessao", "Exceção"),
            ("adevogado", "Advogado"),
            ("poblema", "Problema"),
            ("fasendo", "Fazendo"),
            ("erado", "Errado"),
            ("erada", "Errada"),
            ("abraco", "Abraço"),
            ("arvore", "Árvore"),
            ("maquina", "Máquina"),
            ("seculo", "Século"),
            ("musica", "Música"),
            ("vantajem", "Vantagem"),
            ("passajem", "Passagem"),
            ("linguajem", "Linguagem"),
            ("mortandela", "Mortadela"),
            ("salchicha", "Salsicha"),
            ("sombrancelha", "Sobrancelha"),
            ("intender", "Entender"),
        ];

        for (input, expected) in spelling_errors {
            let lints = eng.analyze(input);
            assert_eq!(
                lints.len(),
                1,
                "Esperava exatamente 1 erro para {input:?}, obteve: {lints:?}"
            );
            assert_eq!(lints[0].rule, "ortografia");
            assert_eq!(
                lints[0].suggestions.first().map(String::as_str),
                Some(expected),
                "Esperava {expected:?} no topo para {input:?}, obteve: {:?}",
                lints[0].suggestions
            );
        }

        // Parônimo clássico permanece detectado
        let concerteza = eng.analyze("concerteza");
        assert_eq!(concerteza.len(), 1);
        assert_eq!(concerteza[0].rule, "paronimos");
        assert_eq!(concerteza[0].suggestions, vec!["Com certeza"]);

        // Ênclises sem acento obrigatório continuam sinalizadas
        for bad_enclitic in ["faze-lo", "torna-lo"] {
            let lints = eng.analyze(bad_enclitic);
            assert!(
                lints.iter().any(|l| l.rule == "ortografia"),
                "Esperava erro ortográfico em {bad_enclitic:?}, obteve: {lints:?}"
            );
        }

        // Preditor de próxima palavra continua íntegro com a FST enriquecida
        assert_eq!(eng.predict_next("Bom dia, "), Some("tudo".to_string()));
        assert_eq!(eng.predict_next("Bom dia, tudo "), Some("bem".to_string()));
        assert_eq!(eng.predict_next("Eu vou "), Some("para".to_string()));
        assert_eq!(eng.predict_next("O que você "), Some("acha".to_string()));
        assert_eq!(eng.predict_next("Gostaria de "), Some("saber".to_string()));
    }
}