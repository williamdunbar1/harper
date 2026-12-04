use fst::Map;
use serde::Serialize;

use crate::meta::WordMeta;
use crate::spellcheck::capitalize_first;
use crate::tokenizer::{Span, Token, TokenKind};

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Lint {
    pub span: Span,
    pub rule: &'static str,
    pub message: String,
    pub suggestions: Vec<String>,
}

pub trait Linter {
    fn lint(&self, tokens: &[Token]) -> Vec<Lint>;
}

fn preserve_case_at(reference: &str, replacement: &str, force_capitalize: bool) -> String {
    if reference.chars().count() > 1 && reference.chars().all(|c| !c.is_lowercase()) {
        return replacement.to_uppercase();
    }
    if force_capitalize || reference.chars().next().is_some_and(|c| c.is_uppercase()) {
        return capitalize_first(replacement);
    }
    replacement.to_string()
}

/// Detecta palavras repetidas em sequência ("de de", "o o").
pub struct PalavraDuplicada;

impl Linter for PalavraDuplicada {
    fn lint(&self, tokens: &[Token]) -> Vec<Lint> {
        let mut lints = Vec::new();
        for win in tokens.windows(2) {
            let (a, b) = (&win[0], &win[1]);
            if a.kind == TokenKind::Word
                && b.kind == TokenKind::Word
                && !b.preceded_by_newline
                && a.lower == b.lower
            {
                lints.push(Lint {
                    span: Span {
                        start: a.span.start,
                        end: b.span.end,
                    },
                    rule: "palavra_duplicada",
                    message: format!("Palavra repetida: \"{}\".", a.text),
                    suggestions: vec![preserve_case_at(&a.text, &a.text, a.sentence_start)],
                });
            }
        }
        lints
    }
}

/// Regras completas de crase (proibições e usos obrigatórios).
pub struct CraseRules;

impl Linter for CraseRules {
    fn lint(&self, tokens: &[Token]) -> Vec<Lint> {
        let mut lints = Vec::new();

        let forbidden_pronouns = [
            "você", "vocês", "ele", "ela", "eles", "elas", "mim", "ti", "nós", "vós",
            "alguém", "ninguém", "tudo", "nada", "cada", "qualquer", "quaisquer",
            "essa", "esta", "esse", "este", "isso", "isto", "quem", "cujo", "cuja",
            "um", "uma", "uns", "umas",
        ];

        for i in 0..tokens.len() {
            let a = &tokens[i];
            if a.kind != TokenKind::Word {
                continue;
            }

            let prev = if i > 0 && !a.preceded_by_newline {
                Some(&tokens[i - 1])
            } else {
                None
            };
            let next = tokens.get(i + 1).filter(|t| !t.preceded_by_newline);
            let next2 = if next.is_some() {
                tokens.get(i + 2).filter(|t| !t.preceded_by_newline)
            } else {
                None
            };

            if matches!(a.lower.as_str(), "à" | "á") {
                if let Some(b) = next {
                    if b.kind == TokenKind::Word {
                        let fixed_a = if a.sentence_start || matches!(a.text.as_str(), "À" | "Á") {
                            "A"
                        } else {
                            "a"
                        };

                        if b.meta.contains(WordMeta::VERBO | WordMeta::INFINITIVO)
                            && !b.meta.contains(WordMeta::FEMININO)
                        {
                            lints.push(Lint {
                                span: Span { start: a.span.start, end: b.span.end },
                                rule: "crase",
                                message: "Não se usa crase antes de verbos.".into(),
                                suggestions: vec![format!("{fixed_a} {}", b.text)],
                            });
                            continue;
                        }

                        let pure_masc_noun = b.meta.contains(WordMeta::SUBSTANTIVO | WordMeta::MASCULINO)
                            && !b.meta.contains(WordMeta::FEMININO)
                            && !b.meta.contains(WordMeta::VERBO)
                            && !b.meta.contains(WordMeta::ADVERBIO);
                        if pure_masc_noun {
                            lints.push(Lint {
                                span: Span { start: a.span.start, end: b.span.end },
                                rule: "crase",
                                message: "Não se usa crase antes de palavras masculinas.".into(),
                                suggestions: vec![format!("{fixed_a} {}", b.text)],
                            });
                            continue;
                        }

                        if forbidden_pronouns.contains(&b.lower.as_str()) {
                            lints.push(Lint {
                                span: Span { start: a.span.start, end: b.span.end },
                                rule: "crase",
                                message: format!("Não se usa crase antes de \"{}\".", b.text),
                                suggestions: vec![format!("{fixed_a} {}", b.text)],
                            });
                            continue;
                        }

                        if prev.is_some_and(|p| p.kind == TokenKind::Word && p.lower == b.lower) {
                            lints.push(Lint {
                                span: a.span,
                                rule: "crase",
                                message: "Não se usa crase entre palavras repetidas.".into(),
                                suggestions: vec![fixed_a.to_string()],
                            });
                            continue;
                        }
                    }
                }
            }

            if a.lower == "as" && next.is_some_and(|b| b.lower == "vezes") {
                let has_quantifier = prev.is_some_and(|p| {
                    matches!(p.lower.as_str(), "todas" | "algumas" | "poucas" | "muitas" | "duas" | "três" | "estas" | "essas")
                });
                if !has_quantifier {
                    lints.push(Lint {
                        span: a.span,
                        rule: "crase",
                        message: "Locução adverbial feminina: usa-se crase em \"às vezes\".".into(),
                        suggestions: vec![preserve_case_at(&a.text, "às", a.sentence_start)],
                    });
                }
            } else if a.lower == "a" {
                if let Some(b) = next {
                    match b.lower.as_str() {
                        "aquele" | "aquela" | "aqueles" | "aquelas" | "aquilo" => {
                            let contracted = format!("à{}", &b.lower[1..]);
                            lints.push(Lint {
                                span: Span { start: a.span.start, end: b.span.end },
                                rule: "crase",
                                message: "Contração obrigatória com crase.".into(),
                                suggestions: vec![preserve_case_at(&a.text, &contracted, a.sentence_start)],
                            });
                        }
                        "toa" => {
                            lints.push(Lint {
                                span: a.span,
                                rule: "crase",
                                message: "Locução adverbial: usa-se crase em \"à toa\".".into(),
                                suggestions: vec![preserve_case_at(&a.text, "à", a.sentence_start)],
                            });
                        }
                        "medida" if next2.is_some_and(|c| c.lower == "que") => {
                            lints.push(Lint {
                                span: a.span,
                                rule: "crase",
                                message: "Locução conjuntiva: usa-se crase em \"à medida que\".".into(),
                                suggestions: vec![preserve_case_at(&a.text, "à", a.sentence_start)],
                            });
                        }
                        "procura" | "espera" | "beira" if next2.is_some_and(|c| c.lower == "de") => {
                            lints.push(Lint {
                                span: a.span,
                                rule: "crase",
                                message: "Locução prepositiva feminina: usa-se crase.".into(),
                                suggestions: vec![preserve_case_at(&a.text, "à", a.sentence_start)],
                            });
                        }
                        _ => {}
                    }
                }
            }
        }

        lints
    }
}

/// Regras para os quatro porquês ("porque", "por que", "porquê", "por quê").
pub struct PorquesRules;

impl Linter for PorquesRules {
    fn lint(&self, tokens: &[Token]) -> Vec<Lint> {
        let mut lints = Vec::new();
        let determiners = ["o", "os", "um", "uns", "esse", "este", "aquele", "meu", "seu", "do", "no"];

        for i in 0..tokens.len() {
            let tok = &tokens[i];
            if tok.kind != TokenKind::Word {
                continue;
            }

            let prev = if i > 0 && !tok.preceded_by_newline {
                Some(&tokens[i - 1])
            } else {
                None
            };
            let next = tokens.get(i + 1).filter(|t| !t.preceded_by_newline);
            let next2 = if next.is_some() {
                tokens.get(i + 2).filter(|t| !t.preceded_by_newline)
            } else {
                None
            };

            if tok.lower == "porque" {
                if next.is_some_and(|n| n.text == "?") {
                    lints.push(Lint {
                        span: tok.span,
                        rule: "porques",
                        message: "Em fim de frase interrogativa, usa-se \"por quê\" (separado e com acento).".into(),
                        suggestions: vec![preserve_case_at(&tok.text, "por quê", tok.sentence_start)],
                    });
                    continue;
                }

                if prev.is_some_and(|p| determiners.contains(&p.lower.as_str())) {
                    lints.push(Lint {
                        span: tok.span,
                        rule: "porques",
                        message: "Quando substantivado (após artigo/determinante), usa-se \"porquê\".".into(),
                        suggestions: vec![preserve_case_at(&tok.text, "porquê", tok.sentence_start)],
                    });
                    continue;
                }

                if tok.sentence_start {
                    let ends_with_question = tokens[i + 1..]
                        .iter()
                        .take_while(|t| !t.preceded_by_newline && !matches!(t.text.as_str(), "." | "!" | "…"))
                        .any(|t| t.text == "?");
                    if ends_with_question {
                        lints.push(Lint {
                            span: tok.span,
                            rule: "porques",
                            message: "Em início de pergunta, escreve-se separado: \"Por que\".".into(),
                            suggestions: vec![preserve_case_at(&tok.text, "por que", tok.sentence_start)],
                        });
                    }
                }
            } else if tok.lower == "por" && next.is_some_and(|n| n.lower == "que") {
                let q = next.unwrap();
                let full_span = Span { start: tok.span.start, end: q.span.end };

                if next2.is_some_and(|n2| matches!(n2.text.as_str(), "." | "!" | "?" | "…" | "," | ";" | ":")) {
                    lints.push(Lint {
                        span: full_span,
                        rule: "porques",
                        message: "Antes de pausa ou fim de frase, usa-se acento: \"por quê\".".into(),
                        suggestions: vec![preserve_case_at(&tok.text, "por quê", tok.sentence_start)],
                    });
                } else if prev.is_some_and(|p| determiners.contains(&p.lower.as_str())) {
                    lints.push(Lint {
                        span: full_span,
                        rule: "porques",
                        message: "Substantivo (sinônimo de motivo): escreve-se junto com acento: \"porquê\".".into(),
                        suggestions: vec![preserve_case_at(&tok.text, "porquê", tok.sentence_start)],
                    });
                }
            }
        }

        lints
    }
}

/// Verifica concordância nominal entre artigo e substantivo, além de "menas" e "meio".
pub struct ConcordanciaNominal;

#[derive(Clone, Copy, PartialEq, Eq)]
enum ArticleFamily {
    Definite,
    Indefinite,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Gender {
    Masc,
    Fem,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Number {
    Sg,
    Pl,
}

fn classify_article(lower: &str) -> Option<(ArticleFamily, Gender, Number)> {
    match lower {
        "o" => Some((ArticleFamily::Definite, Gender::Masc, Number::Sg)),
        "os" => Some((ArticleFamily::Definite, Gender::Masc, Number::Pl)),
        "a" => Some((ArticleFamily::Definite, Gender::Fem, Number::Sg)),
        "as" => Some((ArticleFamily::Definite, Gender::Fem, Number::Pl)),
        "um" => Some((ArticleFamily::Indefinite, Gender::Masc, Number::Sg)),
        "uns" => Some((ArticleFamily::Indefinite, Gender::Masc, Number::Pl)),
        "uma" => Some((ArticleFamily::Indefinite, Gender::Fem, Number::Sg)),
        "umas" => Some((ArticleFamily::Indefinite, Gender::Fem, Number::Pl)),
        _ => None,
    }
}

fn article_form(family: ArticleFamily, gender: Gender, number: Number) -> &'static str {
    match (family, gender, number) {
        (ArticleFamily::Definite, Gender::Masc, Number::Sg) => "o",
        (ArticleFamily::Definite, Gender::Masc, Number::Pl) => "os",
        (ArticleFamily::Definite, Gender::Fem, Number::Sg) => "a",
        (ArticleFamily::Definite, Gender::Fem, Number::Pl) => "as",
        (ArticleFamily::Indefinite, Gender::Masc, Number::Sg) => "um",
        (ArticleFamily::Indefinite, Gender::Masc, Number::Pl) => "uns",
        (ArticleFamily::Indefinite, Gender::Fem, Number::Sg) => "uma",
        (ArticleFamily::Indefinite, Gender::Fem, Number::Pl) => "umas",
    }
}

const PREPOSITION_A_IDIOMS: &[&str] = &[
    "pé", "prazo", "tempo", "cavalo", "bordo", "caminho", "favor", "fundo", "gosto", "jeito",
    "jato", "laser", "óleo", "gás", "vapor", "diesel", "álcool", "lenha", "seco", "frio",
    "quente", "ponto", "rigor", "salvo", "sério", "título", "trabalho", "pedido", "cargo",
    "mando", "serviço", "custo", "crédito", "débito", "dinheiro", "granel", "varejo",
    "domicílio", "cabo", "par", "termo", "troco", "pino", "prumo", "esmo", "galope", "trote",
    "nado", "remo", "princípio", "respeito", "propósito", "exemplo", "fim", "nível", "peso",
    "quilo", "litro", "metro", "preço", "passo", "lado", "ano", "mês", "dia", "meio",
    "despeito", "pretexto", "convite", "comando", "cuidado", "olho", "curto", "longo", "médio",
    "norte", "sul", "leste", "oeste", "sábado", "domingo", "janeiro", "fevereiro", "março",
    "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
];

fn is_nominal_context_for_a(
    tokens: &[Token],
    art_idx: usize,
    art: &Token,
    sub: &Token,
    sub_masc: bool,
    sub_fem: bool,
    sub_sg: bool,
    sub_pl: bool,
) -> bool {
    if !sub_masc || sub_fem || !sub_sg || sub_pl {
        return false;
    }
    if PREPOSITION_A_IDIOMS.contains(&sub.lower.as_str()) {
        return false;
    }

    let prev = if art_idx > 0 && !art.preceded_by_newline {
        Some(&tokens[art_idx - 1])
    } else {
        None
    };
    let prev2 = if art_idx >= 2 && !art.preceded_by_newline && !tokens[art_idx - 1].preceded_by_newline {
        Some(&tokens[art_idx - 2])
    } else {
        None
    };

    if prev.is_some_and(|p| p.lower == sub.lower || matches!(p.lower.as_str(), "de" | "desde" | "entre")) {
        return false;
    }
    if prev2.is_some_and(|p2| matches!(p2.lower.as_str(), "de" | "desde" | "entre")) {
        return false;
    }

    if art.sentence_start {
        return true;
    }

    prev.is_some_and(|p| {
        matches!(p.text.as_str(), "," | ";" | ":" | "(" | "—" | "-")
            || matches!(
                p.lower.as_str(),
                "vi" | "viu" | "ver" | "comprei" | "comprou" | "comprar" | "peguei" | "pegou"
                    | "pegar" | "trouxe" | "trazer" | "abri" | "abriu" | "abrir" | "fechei"
                    | "fechou" | "fechar" | "usei" | "usou" | "usar" | "tem" | "tenho" | "tinha"
                    | "teve" | "ter" | "é" | "era" | "ser" | "está" | "estava" | "ficou" | "perdi"
                    | "perdeu" | "perder" | "achei" | "achou" | "achar" | "encontrei" | "encontrou"
                    | "lavei" | "vendi" | "aluguei" | "quero" | "preciso" | "fiz" | "fez" | "fazer"
                    | "deixei" | "deixou" | "coloquei" | "colocou" | "tirei" | "tirou" | "levei"
                    | "levou" | "recebi" | "recebeu" | "enviei" | "enviou" | "mandei" | "mandou"
                    | "mostrei" | "mostrou" | "quebrei" | "quebrou" | "escolhi" | "escolheu"
                    | "troquei" | "trocou" | "que" | "e" | "mas" | "porque" | "se" | "quando"
                    | "onde" | "como"
            )
    })
}

fn pick_valid_dict_form(candidates: Vec<String>, required_flag: WordMeta, dict: Option<&Map<Vec<u8>>>) -> Option<String> {
    if let Some(d) = dict {
        for cand in &candidates {
            if let Some(raw) = d.get(cand.as_bytes()) {
                let meta = WordMeta::from_bits_truncate(raw);
                if meta.contains(required_flag) {
                    return Some(cand.clone());
                }
            }
        }
        for cand in &candidates {
            if d.contains_key(cand.as_bytes()) {
                return Some(cand.clone());
            }
        }
        None
    } else {
        candidates.into_iter().next()
    }
}

fn pluralize_ptbr(lower: &str, dict: Option<&Map<Vec<u8>>>) -> Option<String> {
    let mut cands = Vec::new();
    if let Some(stem) = lower.strip_suffix("ão") {
        cands.push(format!("{stem}ões"));
        cands.push(format!("{stem}ãos"));
        cands.push(format!("{stem}ães"));
    } else if let Some(stem) = lower.strip_suffix('m') {
        cands.push(format!("{stem}ns"));
    } else if let Some(stem) = lower.strip_suffix("al") {
        cands.push(format!("{stem}ais"));
    } else if let Some(stem) = lower.strip_suffix("el") {
        cands.push(format!("{stem}éis"));
        cands.push(format!("{stem}eis"));
    } else if let Some(stem) = lower.strip_suffix("ol") {
        cands.push(format!("{stem}óis"));
        cands.push(format!("{stem}ois"));
    } else if let Some(stem) = lower.strip_suffix("ul") {
        cands.push(format!("{stem}uis"));
    } else if let Some(stem) = lower.strip_suffix("il") {
        cands.push(format!("{stem}is"));
        cands.push(format!("{stem}eis"));
    } else if lower.ends_with('r') || lower.ends_with('z') {
        cands.push(format!("{lower}es"));
    } else if let Some(stem) = lower.strip_suffix("ês") {
        cands.push(format!("{stem}eses"));
    } else if let Some(stem) = lower.strip_suffix("ís") {
        cands.push(format!("{stem}íses"));
    } else if lower.ends_with('s') {
        cands.push(format!("{lower}es"));
    } else {
        cands.push(format!("{lower}s"));
    }

    pick_valid_dict_form(cands, WordMeta::PLURAL, dict)
}

fn singularize_ptbr(lower: &str, dict: Option<&Map<Vec<u8>>>) -> Option<String> {
    let mut cands = Vec::new();
    if let Some(stem) = lower.strip_suffix("ões") {
        cands.push(format!("{stem}ão"));
    } else if let Some(stem) = lower.strip_suffix("ãos") {
        cands.push(format!("{stem}ão"));
    } else if let Some(stem) = lower.strip_suffix("ães") {
        cands.push(format!("{stem}ão"));
    } else if let Some(stem) = lower.strip_suffix("ns") {
        cands.push(format!("{stem}m"));
    } else if let Some(stem) = lower.strip_suffix("ais") {
        cands.push(format!("{stem}al"));
    } else if let Some(stem) = lower.strip_suffix("éis") {
        cands.push(format!("{stem}el"));
    } else if let Some(stem) = lower.strip_suffix("eis") {
        cands.push(format!("{stem}el"));
        cands.push(format!("{stem}il"));
    } else if let Some(stem) = lower.strip_suffix("óis") {
        cands.push(format!("{stem}ol"));
    } else if let Some(stem) = lower.strip_suffix("ois") {
        cands.push(format!("{stem}ol"));
    } else if let Some(stem) = lower.strip_suffix("uis") {
        cands.push(format!("{stem}ul"));
    } else if let Some(stem) = lower.strip_suffix("eses") {
        cands.push(format!("{stem}ês"));
        cands.push(format!("{stem}es"));
    } else if let Some(stem) = lower.strip_suffix("íses") {
        cands.push(format!("{stem}ís"));
    } else if let Some(stem) = lower.strip_suffix("es") {
        cands.push(stem.to_string());
        if let Some(s_stem) = lower.strip_suffix('s') {
            cands.push(s_stem.to_string());
        }
    } else if let Some(stem) = lower.strip_suffix('s') {
        cands.push(stem.to_string());
    }

    pick_valid_dict_form(cands, WordMeta::SINGULAR, dict)
}

fn match_noun_case(original: &str, inflected: &str) -> String {
    if original.chars().count() > 1 && original.chars().all(|c| !c.is_lowercase()) {
        return inflected.to_uppercase();
    }
    if original.chars().next().is_some_and(|c| c.is_uppercase()) {
        return capitalize_first(inflected);
    }
    inflected.to_string()
}

fn match_article_case(art: &Token, target: &str, noun_all_caps: bool) -> String {
    if noun_all_caps {
        return target.to_uppercase();
    }
    preserve_case_at(&art.text, target, art.sentence_start)
}

impl ConcordanciaNominal {
    pub fn lint_with_dict(&self, tokens: &[Token], dict: Option<&Map<Vec<u8>>>) -> Vec<Lint> {
        let mut lints = Vec::new();

        for i in 0..tokens.len() {
            let tok = &tokens[i];
            if tok.kind != TokenKind::Word {
                continue;
            }

            if tok.lower == "menas" {
                lints.push(Lint {
                    span: tok.span,
                    rule: "concordancia_nominal",
                    message: "A palavra \"menos\" é invariável (não existe \"menas\").".into(),
                    suggestions: vec![preserve_case_at(&tok.text, "menos", tok.sentence_start)],
                });
                continue;
            }

            if tok.lower == "meia" {
                if let Some(next) = tokens.get(i + 1).filter(|t| !t.preceded_by_newline) {
                    let is_fem_adj = next.kind == TokenKind::Word
                        && next.meta.contains(WordMeta::ADJETIVO | WordMeta::FEMININO)
                        && !next.meta.contains(WordMeta::SUBSTANTIVO);
                    if is_fem_adj {
                        lints.push(Lint {
                            span: tok.span,
                            rule: "concordancia_nominal",
                            message: "No sentido de \"um pouco\" (advérbio), \"meio\" não varia.".into(),
                            suggestions: vec![preserve_case_at(&tok.text, "meio", tok.sentence_start)],
                        });
                    }
                }
            }
        }

        for (i, win) in tokens.windows(2).enumerate() {
            let (art, sub) = (&win[0], &win[1]);
            if art.kind != TokenKind::Word || sub.kind != TokenKind::Word || sub.preceded_by_newline {
                continue;
            }

            let Some((art_family, art_gender, art_num)) = classify_article(&art.lower) else {
                continue;
            };

            let is_pure_noun = sub.meta.contains(WordMeta::SUBSTANTIVO)
                && !sub.meta.contains(WordMeta::VERBO)
                && !sub.meta.contains(WordMeta::ADVERBIO)
                && !sub.meta.contains(WordMeta::PREPOSICAO);
            if !is_pure_noun {
                continue;
            }

            let sub_masc = sub.meta.contains(WordMeta::MASCULINO);
            let sub_fem = sub.meta.contains(WordMeta::FEMININO);
            let sub_sg = sub.meta.contains(WordMeta::SINGULAR);
            let sub_pl = sub.meta.contains(WordMeta::PLURAL);

            if art.lower == "a"
                && !is_nominal_context_for_a(tokens, i, art, sub, sub_masc, sub_fem, sub_sg, sub_pl)
            {
                continue;
            }

            let conflito_genero = (sub_masc ^ sub_fem)
                && ((art_gender == Gender::Masc && sub_fem)
                    || (art_gender == Gender::Fem && sub_masc));

            let conflito_numero = (sub_sg ^ sub_pl)
                && ((art_num == Number::Sg && sub_pl)
                    || (art_num == Number::Pl && sub_sg));

            if !conflito_genero && !conflito_numero {
                continue;
            }

            let target_gender = if sub_masc && !sub_fem {
                Gender::Masc
            } else if sub_fem && !sub_masc {
                Gender::Fem
            } else {
                art_gender
            };

            let noun_all_caps = sub.text.chars().count() > 1 && sub.text.chars().all(|c| !c.is_lowercase());
            let mut suggestions = Vec::new();

            if !conflito_numero {
                let art_fixed = match_article_case(art, article_form(art_family, target_gender, art_num), noun_all_caps);
                suggestions.push(format!("{art_fixed} {}", sub.text));
            } else if art_num == Number::Pl {
                if let Some(plural) = pluralize_ptbr(&sub.lower, dict) {
                    let art_pl = match_article_case(art, article_form(art_family, target_gender, Number::Pl), noun_all_caps);
                    suggestions.push(format!("{art_pl} {}", match_noun_case(&sub.text, &plural)));
                }
                let art_sg = match_article_case(art, article_form(art_family, target_gender, Number::Sg), noun_all_caps);
                suggestions.push(format!("{art_sg} {}", sub.text));
            } else {
                let art_pl = match_article_case(art, article_form(art_family, target_gender, Number::Pl), noun_all_caps);
                suggestions.push(format!("{art_pl} {}", sub.text));
                if let Some(singular) = singularize_ptbr(&sub.lower, dict) {
                    let art_sg = match_article_case(art, article_form(art_family, target_gender, Number::Sg), noun_all_caps);
                    suggestions.push(format!("{art_sg} {}", match_noun_case(&sub.text, &singular)));
                }
            }

            lints.push(Lint {
                span: Span {
                    start: art.span.start,
                    end: sub.span.end,
                },
                rule: "concordancia_nominal",
                message: format!(
                    "Erro de concordância nominal entre \"{}\" e \"{}\".",
                    art.text, sub.text
                ),
                suggestions,
            });
        }

        lints
    }
}

impl Linter for ConcordanciaNominal {
    fn lint(&self, tokens: &[Token]) -> Vec<Lint> {
        self.lint_with_dict(tokens, None)
    }
}

/// Verifica concordância verbal (sujeito + verbo e verbos impessoais haver/fazer).
pub struct ConcordanciaVerbal;

impl Linter for ConcordanciaVerbal {
    fn lint(&self, tokens: &[Token]) -> Vec<Lint> {
        let mut lints = Vec::new();

        let eu_map: &[(&str, &str)] = &[
            ("vai", "vou"), ("foi", "fui"), ("é", "sou"), ("está", "estou"), ("tá", "estou"),
            ("tem", "tenho"), ("fez", "fiz"), ("faz", "faço"), ("quer", "quero"), ("sabe", "sei"),
            ("veio", "vim"), ("viu", "vi"), ("deu", "dei"), ("fala", "falo"), ("acha", "acho"),
            ("pensa", "penso"), ("gosta", "gosto"), ("precisa", "preciso"),
        ];

        let nos_map: &[(&str, &str)] = &[
            ("vai", "vamos"), ("foi", "fomos"), ("é", "somos"), ("era", "éramos"),
            ("está", "estamos"), ("tá", "estamos"), ("estava", "estávamos"), ("tava", "estávamos"),
            ("tem", "temos"), ("tinha", "tínhamos"), ("fez", "fizemos"), ("faz", "fazemos"),
            ("pode", "podemos"), ("podia", "podíamos"), ("quer", "queremos"), ("queria", "queríamos"),
            ("sabe", "sabemos"), ("sabia", "sabíamos"), ("disse", "dissemos"), ("diz", "dizemos"),
            ("veio", "viemos"), ("viu", "vimos"), ("vê", "vemos"), ("deu", "demos"), ("dá", "damos"),
            ("ficou", "ficamos"), ("fica", "ficamos"), ("chegou", "chegamos"), ("chega", "chegamos"),
            ("comprou", "compramos"), ("compra", "compramos"), ("precisa", "precisamos"),
            ("precisou", "precisamos"), ("gosta", "gostamos"), ("gostou", "gostamos"),
        ];

        let ele_map: &[(&str, &str)] = &[
            ("vão", "vai"), ("foram", "foi"), ("são", "é"), ("estão", "está"),
            ("têm", "tem"), ("fizeram", "fez"), ("fazem", "faz"), ("querem", "quer"),
            ("sabem", "sabe"), ("vieram", "veio"), ("viram", "viu"), ("deram", "deu"),
        ];

        let eles_map: &[(&str, &str)] = &[
            ("vai", "vão"), ("foi", "foram"), ("é", "são"), ("era", "eram"),
            ("está", "estão"), ("tá", "estão"), ("estava", "estavam"), ("tava", "estavam"),
            ("tem", "têm"), ("fez", "fizeram"), ("faz", "fazem"), ("pode", "podem"),
            ("quer", "querem"), ("sabe", "sabem"), ("disse", "disseram"), ("veio", "vieram"),
            ("vem", "vêm"), ("viu", "viram"), ("deu", "deram"), ("ficou", "ficaram"),
            ("chegou", "chegaram"), ("comprou", "compraram"), ("precisa", "precisam"),
            ("gosta", "gostam"),
        ];

        let a_gente_map: &[(&str, &str)] = &[
            ("vamos", "vai"), ("fomos", "foi"), ("somos", "é"), ("éramos", "era"),
            ("estamos", "está"), ("estávamos", "estava"), ("temos", "tem"), ("tínhamos", "tinha"),
            ("fizemos", "fez"), ("fazemos", "faz"), ("podemos", "pode"), ("queremos", "quer"),
            ("sabemos", "sabe"), ("dissemos", "disse"), ("viemos", "veio"), ("vimos", "viu"),
            ("demos", "deu"), ("ficamos", "ficou"), ("chegamos", "chegou"), ("compramos", "comprou"),
            ("precisamos", "precisa"), ("gostamos", "gosta"),
        ];

        let modifiers = [
            "não", "nao", "náo", "já", "ja", "só", "so", "também", "tambem",
            "ainda", "sempre", "nunca", "jamais", "nem",
        ];
        let time_units = ["dias", "semanas", "meses", "anos", "horas", "minutos"];
        let time_quantifiers = [
            "quase", "uns", "umas", "mais", "cerca", "alguns", "vários", "muitos", "poucos",
        ];
        let blocked_prev_tokens = [
            "para", "pra", "com", "de", "em", "por", "sem", "entre", "sobre", "contra",
            "até", "perante", "sob", "após", "desde", "a", "ao", "à", "aos", "às",
            "do", "da", "dos", "das", "no", "na", "nos", "nas", "pelo", "pela", "pelos", "pelas",
            "e", "ou",
        ];
        let irregular_participles = [
            "feito", "dito", "visto", "posto", "escrito", "aberto", "coberto", "morto",
            "preso", "solto", "pago", "ganho", "gasto", "aceito", "entregue", "eleito",
            "impresso", "enxuto", "limpo", "salvo", "seguro", "suspenso", "vindo", "ido",
            "tido", "sido", "estado",
        ];
        let is_participle = |w: &str| {
            irregular_participles.contains(&w)
                || w.ends_with("ado")
                || w.ends_with("ido")
                || w.ends_with("ada")
                || w.ends_with("ida")
                || w.ends_with("ados")
                || w.ends_with("idos")
                || w.ends_with("adas")
                || w.ends_with("idas")
        };

        for i in 0..tokens.len() {
            let subj = &tokens[i];
            if subj.kind != TokenKind::Word {
                continue;
            }

            if subj.lower == "haviam" {
                let mut k = i + 1;
                while let Some(t) = tokens.get(k) {
                    if t.preceded_by_newline {
                        break;
                    }
                    if t.kind == TokenKind::Word
                        && (modifiers.contains(&t.lower.as_str()) || t.lower == "se")
                    {
                        k += 1;
                        continue;
                    }
                    break;
                }
                let is_aux = tokens.get(k).is_some_and(|t| {
                    !t.preceded_by_newline
                        && t.kind == TokenKind::Word
                        && (t.lower == "de" || is_participle(&t.lower))
                });
                if !is_aux {
                    lints.push(Lint {
                        span: subj.span,
                        rule: "concordancia_verbal",
                        message: "No sentido de existir, o verbo \"haver\" fica no singular: \"havia\".".into(),
                        suggestions: vec![preserve_case_at(&subj.text, "havia", subj.sentence_start)],
                    });
                }
                continue;
            }
            if subj.lower == "houveram" {
                let followed_by_por = tokens.get(i + 1).is_some_and(|t| {
                    !t.preceded_by_newline && t.kind == TokenKind::Word && t.lower == "por"
                });
                if !followed_by_por {
                    lints.push(Lint {
                        span: subj.span,
                        rule: "concordancia_verbal",
                        message: "No sentido de existir, o verbo \"haver\" fica no singular: \"houve\".".into(),
                        suggestions: vec![preserve_case_at(&subj.text, "houve", subj.sentence_start)],
                    });
                }
                continue;
            }

            if subj.lower == "fazem" {
                let t1 = tokens.get(i + 1).filter(|t| !t.preceded_by_newline);
                let t2 = if t1.is_some() {
                    tokens.get(i + 2).filter(|t| !t.preceded_by_newline)
                } else {
                    None
                };
                let t3 = if t2.is_some() {
                    tokens.get(i + 3).filter(|t| !t.preceded_by_newline)
                } else {
                    None
                };
                let has_time = t1.is_some_and(|n| time_units.contains(&n.lower.as_str()))
                    || t2.is_some_and(|n| time_units.contains(&n.lower.as_str()))
                    || (t1.is_some_and(|n| time_quantifiers.contains(&n.lower.as_str()))
                        && t3.is_some_and(|n| time_units.contains(&n.lower.as_str())));
                if has_time {
                    lints.push(Lint {
                        span: subj.span,
                        rule: "concordancia_verbal",
                        message: "Indicando tempo decorrido, o verbo \"fazer\" é impessoal: \"faz\".".into(),
                        suggestions: vec![preserve_case_at(&subj.text, "faz", subj.sentence_start)],
                    });
                    continue;
                }
            }

            let preceded_by_non_subject = i > 0
                && !subj.preceded_by_newline
                && blocked_prev_tokens.contains(&tokens[i - 1].lower.as_str());

            // "a gente" + verbo na 1ª pessoa do plural
            if subj.lower == "a"
                && i + 2 < tokens.len()
                && !tokens[i + 1].preceded_by_newline
                && tokens[i + 1].lower == "gente"
            {
                if preceded_by_non_subject {
                    continue;
                }
                let mut v_idx = i + 2;
                if tokens[v_idx].preceded_by_newline {
                    continue;
                }
                while v_idx + 1 < tokens.len()
                    && !tokens[v_idx + 1].preceded_by_newline
                    && modifiers.contains(&tokens[v_idx].lower.as_str())
                {
                    v_idx += 1;
                }
                let verb = &tokens[v_idx];
                if !verb.preceded_by_newline && verb.kind == TokenKind::Word {
                    if let Some(&(_, fixed)) = a_gente_map.iter().find(|&&(bad, _)| bad == verb.lower) {
                        lints.push(Lint {
                            span: verb.span,
                            rule: "concordancia_verbal",
                            message: format!("Com \"a gente\", o verbo fica no singular: \"{}\".", fixed),
                            suggestions: vec![preserve_case_at(&verb.text, fixed, verb.sentence_start)],
                        });
                    }
                }
                continue;
            }

            let table = match subj.lower.as_str() {
                "eu" => Some((eu_map, "Com \"eu\", use a 1ª pessoa do singular")),
                "nós" => Some((nos_map, "Com \"nós\", use a 1ª pessoa do plural")),
                "você" | "ele" | "ela" => Some((ele_map, "O verbo deve concordar no singular com o sujeito")),
                "vocês" | "eles" | "elas" => Some((eles_map, "O verbo deve concordar no plural com o sujeito")),
                _ => None,
            };

            if let Some((map, msg_prefix)) = table {
                if preceded_by_non_subject {
                    continue;
                }
                let mut v_idx = i + 1;
                if v_idx >= tokens.len() || tokens[v_idx].preceded_by_newline {
                    continue;
                }
                while v_idx + 1 < tokens.len()
                    && !tokens[v_idx + 1].preceded_by_newline
                    && modifiers.contains(&tokens[v_idx].lower.as_str())
                {
                    v_idx += 1;
                }
                let verb = &tokens[v_idx];
                if !verb.preceded_by_newline && verb.kind == TokenKind::Word {
                    if let Some(&(_, fixed)) = map.iter().find(|&&(bad, _)| bad == verb.lower) {
                        lints.push(Lint {
                            span: verb.span,
                            rule: "concordancia_verbal",
                            message: format!("{msg_prefix}: \"{}\".", fixed),
                            suggestions: vec![preserve_case_at(&verb.text, fixed, verb.sentence_start)],
                        });
                    }
                }
            }
        }

        lints
    }
}

/// Regras contextuais para parônimos, regência e expressões frequentes.
pub struct ParonimosEExpressoes;

impl Linter for ParonimosEExpressoes {
    fn lint(&self, tokens: &[Token]) -> Vec<Lint> {
        let mut lints = Vec::new();

        let gente_verbs = [
            "vai", "vão", "foi", "fomos", "é", "era", "está", "tá", "estava", "tava",
            "fez", "faz", "pode", "quer", "precisa", "tem", "tinha", "fica", "ficou",
            "chega", "chegou", "sabe", "viu", "vê",
        ];

        let mal_nouns = [
            "humor", "cheiro", "exemplo", "jeito", "negócio", "tempo", "atendimento",
            "gosto", "hábito", "sinal", "estado", "uso", "funcionamento", "resultado",
        ];

        let time_units = ["dias", "semanas", "meses", "anos", "horas", "minutos"];
        let time_quantifiers = [
            "dois", "duas", "três", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez",
            "vários", "várias", "muitos", "muitas", "poucos", "poucas", "alguns", "algumas",
            "tantos", "tantas", "uns", "umas",
        ];
        let static_verbs = ["está", "estão", "estava", "fica", "ficam", "mora", "moram", "trabalha", "vive"];
        let motion_verbs = ["vai", "vão", "ir", "irei", "chegar", "chegou", "leva", "levar"];

        let fixed_typos: &[(&str, &str, &str)] = &[
            ("náo", "não", "Usa-se til em \"não\"."),
            ("concerteza", "com certeza", "Escreve-se separado: \"com certeza\"."),
            ("derrepente", "de repente", "Escreve-se separado: \"de repente\"."),
            ("porisso", "por isso", "Escreve-se separado: \"por isso\"."),
            ("apartir", "a partir", "Escreve-se separado: \"a partir\"."),
            ("seje", "seja", "Forma verbal correta: \"seja\"."),
            ("esteje", "esteja", "Forma verbal correta: \"esteja\"."),
            ("truxe", "trouxe", "Grafia correta do verbo trazer: \"trouxe\"."),
            ("fasso", "faço", "Grafia correta do verbo fazer: \"faço\"."),
            ("embaxo", "embaixo", "Grafia correta: \"embaixo\"."),
            ("encima", "em cima", "Escreve-se separado: \"em cima\"."),
        ];

        for i in 0..tokens.len() {
            let tok = &tokens[i];
            if tok.kind != TokenKind::Word {
                continue;
            }

            let prev = if i > 0 && !tok.preceded_by_newline {
                Some(&tokens[i - 1])
            } else {
                None
            };
            let prev2 = if i >= 2 && !tok.preceded_by_newline && !tokens[i - 1].preceded_by_newline {
                Some(&tokens[i - 2])
            } else {
                None
            };
            let next = tokens.get(i + 1).filter(|t| !t.preceded_by_newline);
            let next2 = if next.is_some() {
                tokens.get(i + 2).filter(|t| !t.preceded_by_newline)
            } else {
                None
            };

            if let Some(&(_, fixed, msg)) = fixed_typos.iter().find(|&&(bad, _, _)| bad == tok.lower) {
                lints.push(Lint {
                    span: tok.span,
                    rule: "paronimos",
                    message: msg.into(),
                    suggestions: vec![preserve_case_at(&tok.text, fixed, tok.sentence_start)],
                });
                continue;
            }

            if tok.lower == "mim" && prev.is_some_and(|p| matches!(p.lower.as_str(), "para" | "pra")) {
                if let Some(n) = next {
                    if n.kind == TokenKind::Word && n.meta.contains(WordMeta::VERBO | WordMeta::INFINITIVO) {
                        lints.push(Lint {
                            span: tok.span,
                            rule: "regencia",
                            message: "Antes de verbo no infinitivo, usa-se o pronome reto \"eu\".".into(),
                            suggestions: vec![preserve_case_at(&tok.text, "eu", tok.sentence_start)],
                        });
                        continue;
                    }
                }
            }

            if tok.lower == "haver"
                && prev.is_some_and(|p| matches!(p.lower.as_str(), "nada" | "tudo" | "algo" | "muito" | "pouco" | "tem" | "têm" | "tinha"))
            {
                lints.push(Lint {
                    span: tok.span,
                    rule: "paronimos",
                    message: "No sentido de relação/correspondência, usa-se \"a ver\".".into(),
                    suggestions: vec![preserve_case_at(&tok.text, "a ver", tok.sentence_start)],
                });
                continue;
            }

            if tok.lower == "agente" {
                let has_determiner = prev.is_some_and(|p| {
                    matches!(p.lower.as_str(), "o" | "a" | "um" | "uma" | "do" | "da" | "no" | "na" | "pelo" | "pela")
                });
                if !has_determiner && next.is_some_and(|n| gente_verbs.contains(&n.lower.as_str())) {
                    lints.push(Lint {
                        span: tok.span,
                        rule: "paronimos",
                        message: "No sentido de \"nós\", escreve-se separado: \"a gente\".".into(),
                        suggestions: vec![preserve_case_at(&tok.text, "a gente", tok.sentence_start)],
                    });
                    continue;
                }
            }

            if tok.lower == "afim" && next.is_some_and(|n| n.lower == "de") {
                lints.push(Lint {
                    span: tok.span,
                    rule: "paronimos",
                    message: "Para indicar intenção ou vontade, usa-se \"a fim\" separado.".into(),
                    suggestions: vec![preserve_case_at(&tok.text, "a fim", tok.sentence_start)],
                });
                continue;
            }

            if tok.lower == "mais" {
                let after_clause_break =
                    tok.sentence_start || prev.is_some_and(|p| matches!(p.text.as_str(), "," | ";" | "—"));
                let followed_by_clause = next.is_some_and(|n| {
                    matches!(
                        n.lower.as_str(),
                        "eu" | "ele" | "ela" | "eles" | "elas" | "nós" | "você" | "vocês"
                            | "não" | "sim" | "hoje" | "agora" | "quando" | "se"
                            | "isso" | "esse" | "essa"
                    )
                });
                if after_clause_break && followed_by_clause {
                    lints.push(Lint {
                        span: tok.span,
                        rule: "paronimos",
                        message: "Conjunção adversativa: use \"mas\" (sem \"i\").".into(),
                        suggestions: vec![preserve_case_at(&tok.text, "mas", tok.sentence_start)],
                    });
                }
            }

            if tok.lower == "mas"
                && prev.is_some_and(|p| {
                    matches!(
                        p.lower.as_str(),
                        "muito" | "bem" | "pouco" | "nada" | "ainda" | "vez" | "nunca" | "jamais"
                    )
                })
            {
                lints.push(Lint {
                    span: tok.span,
                    rule: "paronimos",
                    message: "Advérbio de intensidade/tempo: use \"mais\" (com \"i\").".into(),
                    suggestions: vec![preserve_case_at(&tok.text, "mais", tok.sentence_start)],
                });
            }

            if tok.lower == "mal" && next.is_some_and(|n| mal_nouns.contains(&n.lower.as_str())) {
                lints.push(Lint {
                    span: tok.span,
                    rule: "paronimos",
                    message: "Antes de substantivo (oposto de \"bom\"), usa-se \"mau\".".into(),
                    suggestions: vec![preserve_case_at(&tok.text, "mau", tok.sentence_start)],
                });
            }

            if tok.lower == "a" {
                let preceded_by_future_or_range = prev.is_some_and(|p| {
                    matches!(
                        p.lower.as_str(),
                        "daqui" | "de" | "segunda" | "terça" | "quarta" | "quinta" | "sexta" | "sábado" | "domingo"
                    )
                }) || prev2.is_some_and(|p2| p2.lower == "de");

                if !preceded_by_future_or_range {
                    let is_elapsed_time = match (next, next2) {
                        (Some(n1), Some(n2))
                            if matches!(n1.lower.as_str(), "muito" | "pouco" | "bastante")
                                && n2.lower == "tempo" =>
                        {
                            true
                        }
                        (Some(n1), _) if time_units.contains(&n1.lower.as_str()) => true,
                        (Some(n1), Some(n2))
                            if (n1.kind == TokenKind::Number
                                || time_quantifiers.contains(&n1.lower.as_str()))
                                && time_units.contains(&n2.lower.as_str()) =>
                        {
                            true
                        }
                        _ => false,
                    };

                    if is_elapsed_time {
                        lints.push(Lint {
                            span: tok.span,
                            rule: "paronimos",
                            message: "Para tempo decorrido, usa-se o verbo \"há\".".into(),
                            suggestions: vec![preserve_case_at(&tok.text, "há", tok.sentence_start)],
                        });
                    }
                }
            }

            if tok.lower == "aonde" {
                let has_static = next.is_some_and(|n| static_verbs.contains(&n.lower.as_str()))
                    || next2.is_some_and(|n| static_verbs.contains(&n.lower.as_str()));
                if has_static {
                    lints.push(Lint {
                        span: tok.span,
                        rule: "paronimos",
                        message: "Sem ideia de movimento, prefira \"onde\".".into(),
                        suggestions: vec![preserve_case_at(&tok.text, "onde", tok.sentence_start)],
                    });
                }
            } else if tok.lower == "onde" {
                let matched_idx = if next.is_some_and(|n| motion_verbs.contains(&n.lower.as_str())) {
                    Some(i + 1)
                } else if next2.is_some_and(|n| motion_verbs.contains(&n.lower.as_str())) {
                    Some(i + 2)
                } else {
                    None
                };
                if let Some(m_idx) = matched_idx {
                    let m_tok = &tokens[m_idx];
                    let is_aux_future = matches!(m_tok.lower.as_str(), "vai" | "vão")
                        && tokens
                            .get(m_idx + 1)
                            .filter(|t| !t.preceded_by_newline)
                            .is_some_and(|after| {
                                after.kind == TokenKind::Word
                                    && (after.meta.contains(WordMeta::INFINITIVO)
                                        || matches!(
                                            after.lower.as_str(),
                                            "ser"
                                                | "estar"
                                                | "ficar"
                                                | "acontecer"
                                                | "ocorrer"
                                                | "parar"
                                                | "ter"
                                                | "haver"
                                                | "funcionar"
                                        ))
                            });
                    if !is_aux_future {
                        lints.push(Lint {
                            span: tok.span,
                            rule: "paronimos",
                            message: "Com verbo de movimento, prefira \"aonde\".".into(),
                            suggestions: vec![preserve_case_at(&tok.text, "aonde", tok.sentence_start)],
                        });
                    }
                }
            }

            if tok.lower == "faca" {
                let is_noun_context = prev.is_some_and(|p| {
                    matches!(
                        p.lower.as_str(),
                        "a" | "as" | "uma" | "umas" | "da" | "das" | "na" | "nas"
                            | "pela" | "pelas" | "essa" | "esta" | "aquela" | "minha" | "sua"
                    )
                });

                let is_verb_context = !is_noun_context
                    && (prev.is_some_and(|p| {
                        matches!(
                            p.lower.as_str(),
                            "não" | "nunca" | "jamais" | "me" | "te" | "se" | "nos"
                                | "você" | "ele" | "ela" | "favor"
                        )
                    }) || next.is_some_and(|n| {
                        matches!(
                            n.lower.as_str(),
                            "isso" | "isto" | "aquilo" | "algo" | "nada" | "tudo"
                                | "o" | "a" | "os" | "as" | "um" | "uma" | "parte" | "favor"
                        )
                    }));

                if is_verb_context {
                    lints.push(Lint {
                        span: tok.span,
                        rule: "paronimos",
                        message: "Forma verbal do verbo fazer: use \"faça\" (com cedilha).".into(),
                        suggestions: vec![preserve_case_at(&tok.text, "faça", tok.sentence_start)],
                    });
                }
            }
        }

        lints
    }
}

/// Corrige espaços antes da pontuação ("olá ,") e falta de espaço após vírgula/ponto e vírgula.
pub struct PontuacaoEEspacos;

impl Linter for PontuacaoEEspacos {
    fn lint(&self, tokens: &[Token]) -> Vec<Lint> {
        let mut lints = Vec::new();

        for i in 0..tokens.len() {
            let tok = &tokens[i];
            if tok.kind != TokenKind::Punct {
                continue;
            }

            let prev = if i > 0 { Some(&tokens[i - 1]) } else { None };
            let next = tokens.get(i + 1);

            if matches!(tok.text.as_str(), "," | "." | ";" | ":" | "!" | "?") {
                let is_ellipsis = tok.text == "." && next.is_some_and(|n| n.text == ".");
                if !is_ellipsis {
                    if let Some(p) = prev {
                        if p.kind == TokenKind::Word
                            && !tok.preceded_by_newline
                            && p.span.end < tok.span.start
                        {
                            lints.push(Lint {
                                span: Span {
                                    start: p.span.end,
                                    end: tok.span.end,
                                },
                                rule: "pontuacao",
                                message: format!("Remova o espaço antes de \"{}\".", tok.text),
                                suggestions: vec![tok.text.clone()],
                            });
                        }
                    }
                }
            }

            if matches!(tok.text.as_str(), "," | ";" | "!" | "?") {
                if let Some(n) = next {
                    if n.kind == TokenKind::Word
                        && !n.preceded_by_newline
                        && tok.span.end == n.span.start
                    {
                        lints.push(Lint {
                            span: tok.span,
                            rule: "pontuacao",
                            message: format!("Adicione um espaço após \"{}\".", tok.text),
                            suggestions: vec![format!("{} ", tok.text)],
                        });
                    }
                }
            }
        }

        lints
    }
}

/// Garante inicial maiúscula no começo do texto e após pontuação final.
pub struct CapitalizacaoInicioFrase;

impl Linter for CapitalizacaoInicioFrase {
    fn lint(&self, tokens: &[Token]) -> Vec<Lint> {
        let mut lints = Vec::new();
        for token in tokens {
            if token.kind == TokenKind::Word
                && token.sentence_start
                && token.text.chars().next().is_some_and(|c| c.is_lowercase())
            {
                lints.push(Lint {
                    span: token.span,
                    rule: "capitalizacao_frase",
                    message: "Inicie a frase com letra maiúscula.".into(),
                    suggestions: vec![capitalize_first(&token.text)],
                });
            }
        }
        lints
    }
}

#[cfg(test)]
mod tests {
    use fst::Map;

    use super::*;
    use crate::tokenizer::tokenize;

    fn empty_dict() -> Map<Vec<u8>> {
        Map::default()
    }

    #[test]
    fn duplicate_word_does_not_cross_newline() {
        let dict = empty_dict();
        assert_eq!(PalavraDuplicada.lint(&tokenize("de de", &dict)).len(), 1);
        assert!(PalavraDuplicada.lint(&tokenize("Sim\nSim", &dict)).is_empty());
    }

    #[test]
    fn porques_handles_typing_space_newlines_and_sentence_start() {
        let dict = empty_dict();
        // Digitando "Por que " ao vivo não deve virar "Por quê "
        assert!(PorquesRules.lint(&tokenize("Por que ", &dict)).is_empty());

        // Mas antes de pontuação vira "Por quê"
        let end_q = PorquesRules.lint(&tokenize("Por que?", &dict));
        assert_eq!(end_q.len(), 1);
        assert_eq!(end_q[0].suggestions, vec!["Por quê"]);

        // Não atravessa quebra de linha para detectar pergunta
        assert!(PorquesRules
            .lint(&tokenize("Porque eu quis\nVocê vai?", &dict))
            .is_empty());

        // Início de pergunta preserva capitalização
        let start_q = PorquesRules.lint(&tokenize("porque voce foi?", &dict));
        assert_eq!(start_q.len(), 1);
        assert_eq!(start_q[0].suggestions, vec!["Por que"]);
    }

    #[test]
    fn concordancia_verbal_avoids_false_positives_and_detects_multidigit_time() {
        let dict = empty_dict();
        assert!(ConcordanciaVerbal
            .lint(&tokenize("Eles haviam chegado", &dict))
            .is_empty());
        assert!(ConcordanciaVerbal
            .lint(&tokenize("Eles haviam de conseguir", &dict))
            .is_empty());
        assert_eq!(
            ConcordanciaVerbal
                .lint(&tokenize("Haviam muitos problemas", &dict))
                .len(),
            1
        );

        assert!(ConcordanciaVerbal
            .lint(&tokenize("Para nós está ótimo", &dict))
            .is_empty());
        assert!(ConcordanciaVerbal
            .lint(&tokenize("Para eles é fácil", &dict))
            .is_empty());
        assert!(ConcordanciaVerbal
            .lint(&tokenize("Com eles vai ficar bom", &dict))
            .is_empty());
        assert!(ConcordanciaVerbal
            .lint(&tokenize("Eu\nvai dar certo", &dict))
            .is_empty());

        let t10 = ConcordanciaVerbal.lint(&tokenize("Fazem 10 anos", &dict));
        assert_eq!(t10.len(), 1);
        assert_eq!(t10[0].suggestions, vec!["Faz"]);

        let t_quase = ConcordanciaVerbal.lint(&tokenize("Fazem quase 10 anos", &dict));
        assert_eq!(t_quase.len(), 1);
    }

    #[test]
    fn paronimos_handles_mais_mas_onde_aonde_and_time_ranges() {
        let dict = empty_dict();
        assert!(ParonimosEExpressoes
            .lint(&tokenize("Mais uma vez obrigado", &dict))
            .is_empty());
        assert!(ParonimosEExpressoes
            .lint(&tokenize("Mais um detalhe", &dict))
            .is_empty());
        assert_eq!(
            ParonimosEExpressoes
                .lint(&tokenize("Eu queria, mais não deu", &dict))[0]
                .suggestions,
            vec!["mas"]
        );

        assert!(ParonimosEExpressoes
            .lint(&tokenize("de hoje a 2 dias", &dict))
            .is_empty());
        let a10 = ParonimosEExpressoes.lint(&tokenize("a 10 anos", &dict));
        assert_eq!(a10.len(), 1);
        assert_eq!(a10[0].suggestions, vec!["Há"]);

        assert!(ParonimosEExpressoes
            .lint(&tokenize("Onde foi a reunião?", &dict))
            .is_empty());
        assert!(ParonimosEExpressoes
            .lint(&tokenize("Onde vai ser o evento?", &dict))
            .is_empty());
        let onde_vai = ParonimosEExpressoes.lint(&tokenize("Onde você vai?", &dict));
        assert_eq!(onde_vai.len(), 1);
        assert_eq!(onde_vai[0].suggestions, vec!["Aonde"]);
    }

    #[test]
    fn pontuacao_does_not_cross_newline() {
        let dict = empty_dict();
        assert!(PontuacaoEEspacos.lint(&tokenize("Olá\n!", &dict)).is_empty());
        assert!(PontuacaoEEspacos.lint(&tokenize("Olá,\nmundo", &dict)).is_empty());
        assert_eq!(PontuacaoEEspacos.lint(&tokenize("Olá ,", &dict)).len(), 1);
        assert_eq!(PontuacaoEEspacos.lint(&tokenize("Olá,mundo", &dict)).len(), 1);
    }

    #[test]
    fn concordancia_nominal_produces_suggestions_and_avoids_false_positives() {
        use std::collections::BTreeMap;
        use fst::MapBuilder;

        let mut entries = BTreeMap::new();
        let masc_sg = (WordMeta::SUBSTANTIVO | WordMeta::MASCULINO | WordMeta::SINGULAR).bits();
        let masc_pl = (WordMeta::SUBSTANTIVO | WordMeta::MASCULINO | WordMeta::PLURAL).bits();
        let fem_sg = (WordMeta::SUBSTANTIVO | WordMeta::FEMININO | WordMeta::SINGULAR).bits();
        let fem_pl = (WordMeta::SUBSTANTIVO | WordMeta::FEMININO | WordMeta::PLURAL).bits();
        let neutral_sg = (WordMeta::SUBSTANTIVO | WordMeta::SINGULAR).bits();
        let masc_inv = (WordMeta::SUBSTANTIVO | WordMeta::MASCULINO).bits();

        entries.insert("as", (WordMeta::SUBSTANTIVO | WordMeta::ARTIGO | WordMeta::MASCULINO | WordMeta::FEMININO | WordMeta::PLURAL).bits());
        entries.insert("carro", masc_sg);
        entries.insert("carros", masc_pl);
        entries.insert("casa", fem_sg);
        entries.insert("casas", fem_pl);
        entries.insert("coração", neutral_sg);
        entries.insert("corações", (WordMeta::SUBSTANTIVO | WordMeta::PLURAL).bits());
        entries.insert("dia", masc_sg);
        entries.insert("mão", fem_sg);
        entries.insert("mãos", fem_pl);
        entries.insert("ônibus", masc_inv);
        entries.insert("pé", masc_sg);
        entries.insert("prazo", masc_sg);
        entries.insert("problema", masc_sg);
        entries.insert("problemas", masc_pl);

        let mut builder = MapBuilder::memory();
        for (k, v) in entries {
            builder.insert(k.as_bytes(), v).unwrap();
        }
        let dict = Map::new(builder.into_inner().unwrap()).unwrap();

        let check = |s: &str| ConcordanciaNominal.lint_with_dict(&tokenize(s, &dict), Some(&dict));

        assert_eq!(check("a carro")[0].suggestions, vec!["O carro"]);
        assert_eq!(check("Vi a carro")[0].suggestions, vec!["o carro"]);
        assert_eq!(check("um casa")[0].suggestions, vec!["Uma casa"]);
        assert_eq!(check("os casa")[0].suggestions, vec!["As casas", "A casa"]);
        assert_eq!(check("as problema")[0].suggestions, vec!["Os problemas", "O problema"]);
        assert_eq!(check("o carros")[0].suggestions, vec!["Os carros", "O carro"]);
        assert_eq!(check("as mão")[0].suggestions, vec!["As mãos", "A mão"]);

        assert!(check("As casas").is_empty());
        assert!(check("O coração").is_empty());
        assert!(check("O ônibus").is_empty());
        assert!(check("Os ônibus").is_empty());
        assert!(check("Vou a pé").is_empty());
        assert!(check("Pagar a prazo").is_empty());
        assert!(check("Dia a dia").is_empty());
    }
}