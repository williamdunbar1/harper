use fst::Map;
use serde::Serialize;

use crate::meta::WordMeta;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Span {
    pub start: usize,
    pub end: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TokenKind {
    Word,
    Number,
    Punct,
}

#[derive(Clone, Debug)]
pub struct Token {
    pub text: String,
    pub lower: String,
    pub span: Span,
    pub kind: TokenKind,
    pub meta: WordMeta,
    pub sentence_start: bool,
    pub preceded_by_newline: bool,
}

pub fn tokenize(text: &str, dict: &Map<Vec<u8>>) -> Vec<Token> {
    let mut tokens = Vec::new();
    let mut chars = text.chars().peekable();
    let mut utf16_pos = 0usize;
    let mut at_sentence_start = true;
    let mut saw_newline = false;

    while let Some(ch) = chars.next() {
        let ch_len = ch.len_utf16();

        if matches!(ch, '\u{200B}' | '\u{200C}' | '\u{200D}' | '\u{FEFF}') {
            utf16_pos += ch_len;
            continue;
        }

        if ch.is_alphabetic() {
            let start = utf16_pos;
            let mut word = String::new();
            word.push(ch);
            utf16_pos += ch_len;

            while let Some(&next_ch) = chars.peek() {
                if next_ch.is_alphabetic() {
                    word.push(next_ch);
                    utf16_pos += next_ch.len_utf16();
                    chars.next();
                } else if next_ch == '-' {
                    let mut lookahead = chars.clone();
                    lookahead.next();
                    if lookahead.peek().is_some_and(|c| c.is_alphabetic()) {
                        word.push('-');
                        utf16_pos += 1;
                        chars.next();
                    } else {
                        break;
                    }
                } else {
                    break;
                }
            }

            let lower = word.to_lowercase();
            let meta = dict
                .get(lower.as_bytes())
                .map(WordMeta::from_bits_truncate)
                .unwrap_or_else(WordMeta::empty);

            tokens.push(Token {
                text: word,
                lower,
                span: Span {
                    start,
                    end: utf16_pos,
                },
                kind: TokenKind::Word,
                meta,
                sentence_start: at_sentence_start,
                preceded_by_newline: saw_newline,
            });
            at_sentence_start = false;
            saw_newline = false;
        } else if ch.is_ascii_digit() {
            let start = utf16_pos;
            let mut number = String::new();
            number.push(ch);
            utf16_pos += ch_len;

            while let Some(&next_ch) = chars.peek() {
                if next_ch.is_ascii_digit() {
                    number.push(next_ch);
                    utf16_pos += next_ch.len_utf16();
                    chars.next();
                } else if matches!(next_ch, '.' | ',') {
                    let mut lookahead = chars.clone();
                    lookahead.next();
                    if lookahead.peek().is_some_and(|c| c.is_ascii_digit()) {
                        number.push(next_ch);
                        utf16_pos += 1;
                        chars.next();
                    } else {
                        break;
                    }
                } else {
                    break;
                }
            }

            tokens.push(Token {
                text: number.clone(),
                lower: number,
                span: Span {
                    start,
                    end: utf16_pos,
                },
                kind: TokenKind::Number,
                meta: WordMeta::empty(),
                sentence_start: false,
                preceded_by_newline: saw_newline,
            });
            at_sentence_start = false;
            saw_newline = false;
        } else if !ch.is_whitespace() {
            let start = utf16_pos;
            utf16_pos += ch_len;

            if matches!(ch, '!' | '?' | '…') {
                at_sentence_start = true;
            } else if ch == '.' {
                at_sentence_start = !chars.peek().is_some_and(|c| c.is_alphanumeric());
            } else if !matches!(ch, '"' | '\'' | '(' | '[' | '{' | '«' | '“' | '‘') {
                at_sentence_start = false;
            }

            tokens.push(Token {
                text: ch.to_string(),
                lower: ch.to_string(),
                span: Span {
                    start,
                    end: utf16_pos,
                },
                kind: TokenKind::Punct,
                meta: WordMeta::empty(),
                sentence_start: false,
                preceded_by_newline: saw_newline,
            });
            saw_newline = false;
        } else {
            if matches!(ch, '\n' | '\r') {
                at_sentence_start = true;
                saw_newline = true;
            }
            utf16_pos += ch_len;
        }
    }

    tokens
}

#[cfg(test)]
mod tests {
    use fst::Map;

    use super::*;

    fn empty_dict() -> Map<Vec<u8>> {
        Map::default()
    }

    #[test]
    fn groups_multidigit_and_decimal_numbers_as_single_token() {
        let dict = empty_dict();
        let tokens = tokenize("Fazem 10 anos e R$ 1.000,50.", &dict);
        let nums: Vec<&Token> = tokens
            .iter()
            .filter(|t| t.kind == TokenKind::Number)
            .collect();
        assert_eq!(nums.len(), 2);
        assert_eq!(nums[0].text, "10");
        assert_eq!(nums[0].span, Span { start: 6, end: 8 });
        assert_eq!(nums[1].text, "1.000,50");
        assert_eq!(nums[1].span, Span { start: 19, end: 27 });
    }

    #[test]
    fn tracks_utf16_spans_with_emojis_and_zero_width_chars() {
        let dict = empty_dict();
        let tokens = tokenize("😊\u{200B}olá!", &dict);
        assert_eq!(tokens.len(), 3);
        assert_eq!(tokens[0].span, Span { start: 0, end: 2 });
        assert_eq!(tokens[1].text, "olá");
        // 😊 = 2 UTF-16 code units, \u{200B} = 1 UTF-16 code unit -> start = 3, end = 6
        assert_eq!(tokens[1].span, Span { start: 3, end: 6 });
        assert!(!tokens[1].sentence_start);
        assert_eq!(tokens[2].span, Span { start: 6, end: 7 });
    }

    #[test]
    fn dot_followed_by_alnum_does_not_start_new_sentence() {
        let dict = empty_dict();
        let tokens = tokenize("Acesse google.com ou teste@gmail.com hoje.", &dict);
        let words: Vec<&Token> = tokens
            .iter()
            .filter(|t| t.kind == TokenKind::Word)
            .collect();
        assert_eq!(words[0].text, "Acesse");
        assert!(words[0].sentence_start);

        let com_tokens: Vec<&&Token> = words.iter().filter(|w| w.lower == "com").collect();
        assert_eq!(com_tokens.len(), 2);
        assert!(!com_tokens[0].sentence_start);
        assert!(!com_tokens[1].sentence_start);
    }

    #[test]
    fn marks_preceded_by_newline_across_lines() {
        let dict = empty_dict();
        let tokens = tokenize("Sim\nSim\r\nNão", &dict);
        assert_eq!(tokens.len(), 3);
        assert!(!tokens[0].preceded_by_newline);
        assert!(tokens[1].preceded_by_newline);
        assert!(tokens[1].sentence_start);
        assert!(tokens[2].preceded_by_newline);
        assert!(tokens[2].sentence_start);
    }
}