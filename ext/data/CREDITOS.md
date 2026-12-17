# Frequência das palavras

**palavras-ptbr**, por Gerson Locci, com dados da Leipzig Corpora Collection (Universidade de Leipzig). Lista e dados adaptados sob [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

- [Arquivo de origem, saida/ptbr.tsv](https://github.com/gelocci/palavras-ptbr/blob/2e47282acf77fce64da939a401e51698a32f4a22/saida/ptbr.tsv) e [créditos](https://github.com/gelocci/palavras-ptbr/blob/2e47282acf77fce64da939a401e51698a32f4a22/CREDITOS.md).
- [Corpora](https://wortschatz.uni-leipzig.de/en/download/Portuguese) por-br_newscrawl_2011_1M (notícias do Brasil, 2011) e por_news_2024_1M (notícias em português, 2024). D. Goldhahn, T. Eckart, U. Quasthoff, *Building Large Monolingual Dictionaries at the Leipzig Corpora Collection: From 100 to 200 Languages*, LREC 2012.
- O Harper produziu pt_br.freq.gz a partir dos dados da lista. Converteu as formas para minúsculas, manteve apenas formas com pelo menos três letras presentes no FST local, descartou a coluna de classificação, reteve o maior valor publicado por forma, ordenou por grafia e compactou com gzip. A escala logarítmica de 1 a 255 vem da fonte. A preferência por “fantasma” para “fantas” está no código e não altera os dados. O corpus jornalístico não mede especificamente conversas ou gírias.

## Versão distribuída

- Fonte: commit `2e47282acf77fce64da939a401e51698a32f4a22` de `gelocci/palavras-ptbr`.
- SHA-256 de `saida/ptbr.tsv`: `fb48a626b2c275dbad24b3e63cbc7a521ba47fe04780c7f04242abbadc1130c1`.
- Reconstrução usada neste conjunto: FST com 2.709.486 entradas, 84.372 formas elegíveis com frequência, 346.134 bytes compactados em `pt_br.freq.gz`.
- SHA-256 de `pt_br.freq.gz`: `55e96346d07d71367f8250b7162a8384c8aaeb3d62630a982d994f803a086d09`.
- Mudanças sobre a distribuição: conversão a minúsculas, filtro para formas presentes no FST com pelo menos três caracteres, máximo por grafia, exclusão da coluna de nível e ordenação lexicográfica para o índice binário compacto. Nenhuma frequência foi estimada ou alterada.
