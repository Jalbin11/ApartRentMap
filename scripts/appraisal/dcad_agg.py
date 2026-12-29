import csv, sys, json, statistics, collections
d = sys.argv[1]
csv.field_size_limit(10**8)
res = {}
with open(f'{d}/ACCOUNT_INFO.CSV', newline='', encoding='latin-1') as f:
    for r in csv.DictReader(f):
        if r['DIVISION_CD'] != 'RES': continue
        z = (r['PROPERTY_ZIPCODE'] or '').strip()[:5]
        if len(z) == 5 and z.isdigit(): res[r['ACCOUNT_NUM']] = [z, None, None, None]
with open(f'{d}/ACCOUNT_APPRL_YEAR.CSV', newline='', encoding='latin-1') as f:
    for r in csv.DictReader(f):
        a = res.get(r['ACCOUNT_NUM'])
        if a:
            try: a[1] = float(r['TOT_VAL'])
            except: pass
with open(f'{d}/RES_DETAIL.CSV', newline='', encoding='latin-1') as f:
    for r in csv.DictReader(f):
        a = res.get(r['ACCOUNT_NUM'])
        if a and a[2] is None:
            try: a[2] = int(r['NUM_BEDROOMS']); a[3] = float(r['TOT_LIVING_AREA_SF'])
            except: pass
by = collections.defaultdict(lambda: {'all': [], 'psf': [], 'beds': collections.defaultdict(list)})
for z, v, b, sf in res.values():
    if not v or v < 10000 or b is None: continue
    g = by[z]; g['all'].append(v)
    if sf and sf > 300: g['psf'].append(v / sf)
    g['beds'][min(b, 4)].append(v)
out = {}
for z, g in by.items():
    if len(g['all']) < 20: continue
    out[z] = {'n': len(g['all']), 'median': round(statistics.median(g['all'])),
              'p25': round(statistics.quantiles(g['all'], n=4)[0]), 'p75': round(statistics.quantiles(g['all'], n=4)[2]),
              'psf': round(statistics.median(g['psf'])) if g['psf'] else None,
              'beds': {str(k): {'n': len(v), 'median': round(statistics.median(v))} for k, v in g['beds'].items() if len(v) >= 10}}
json.dump(out, open(sys.argv[2], 'w'))
print(len(res), 'res accounts;', len(out), 'zips')
