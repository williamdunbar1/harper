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
}

pub fn tokenize(text: &str, dict: &Map<Vec<u8>>) -> Vec<Token> {
    let mut tokens = Vec::new();
    let mut chars = text.chars().peekable();
    let mut utf16_pos = 0usize;
    let mut at_sentence_start = true;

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
            });
            at_sentence_start = false;
        } else if !ch.is_whitespace() {
            let start = utf16_pos;
            utf16_pos += ch_len;

            if matches!(ch, '.' | '!' | '?' | '…') {
                at_sentence_start = true;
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
            });
        } else {
            if matches!(ch, '\n' | '\r') {
                at_sentence_start = true;
            }
            utf16_pos += ch_len;
        }
    }

    tokens
}