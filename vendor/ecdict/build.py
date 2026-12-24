"""Convert https://github.com/skywind3000/ECDICT/blob/master/ecdict.csv from stdin to sorted TSV."""
import csv
import re
import sys

entries = {}
for row in csv.DictReader(sys.stdin):
    word = row['word']
    if not re.fullmatch("[a-zA-Z][a-zA-Z'-]*", word) or not row['translation']:
        continue
    key = word.lower()
    if word != key and key in entries:
        continue
    phon = row['phonetic'].replace('ә','ə').replace("'",'ˈ').replace(':','ː')
    meaning = ' '.join(row['translation'].split())
    entries[key] = ('/' + phon + '/\\n' if phon else '') + meaning
for word in sorted(entries):
    print(word, entries[word], sep='\t')
