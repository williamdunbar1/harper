//! Produz apenas dados de frequência, sem alterar o FST de ortografia.
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use fst::{Map, Streamer};
use std::{
    collections::BTreeMap,
    env, fs,
    io::{Read, Write},
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut bytes = Vec::new();
    GzDecoder::new(fs::File::open("ext/data/pt_br.fst.gz")?).read_to_end(&mut bytes)?;
    let dict = Map::new(bytes)?;
    let source = fs::read_to_string(env::args().nth(1).ok_or("informe ptbr.tsv")?)?;
    let mut ranked = BTreeMap::new();
    for row in source.lines().skip(1) {
        let mut columns = row.split('\t');
        let word = columns.next().ok_or("palavra")?.to_lowercase();
        let frequency: u8 = columns.next().ok_or("freq")?.parse()?;
        if word.chars().count() >= 3 && dict.contains_key(&word) {
            let best = ranked.entry(word).or_insert(0);
            *best = frequency.max(*best);
        }
    }
    let mut out = GzEncoder::new(
        fs::File::create("ext/data/pt_br.freq.gz")?,
        Compression::best(),
    );
    for (word, frequency) in &ranked {
        writeln!(out, "{word}\t{frequency}")?;
    }
    out.finish()?;
    let (mut eligible, mut hyphens, mut longest) = (0, 0, String::new());
    let mut stream = dict.stream();
    while let Some((key, _)) = stream.next() {
        let word = std::str::from_utf8(key)?;
        if word.chars().count() > 2 {
            eligible += 1;
            hyphens += usize::from(word.contains('-'));
            if word.len() > longest.len() {
                longest = word.to_owned();
            }
        }
    }
    println!(
        "FST={} elegíveis={eligible} hífen={hyphens} com frequência={} longa={longest}",
        dict.len(),
        ranked.len()
    );
    Ok(())
}
