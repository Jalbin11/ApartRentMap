# Tarrant has no situs ZIP; homestead (owner-occupied) owners' mailing ZIP = property ZIP.
import sys, json, statistics, collections
by = collections.defaultdict(lambda: {'all': [], 'psf': [], 'beds': collections.defaultdict(list)})
with open(sys.argv[1], encoding='latin-1') as f:
    h = f.readline().rstrip('\n').split('|'); ix = {k: i for i, k in enumerate(h)}
    for line in f:
        c = line.rstrip('\n').split('|')
        if len(c) < len(h) or c[ix['Property_Class']] not in ('A', 'A1'): continue
        if 'H' not in (c[ix['Exemption_Code']] or ''): continue
        z = c[ix['Owner_Zip']][:5]
        try: v = float(c[ix['Total_Value']])
        except: continue
        if v < 10000 or not z.isdigit(): continue
        g = by[z]; g['all'].append(v)
        try:
            sf = float(c[ix['Living_Area']] or 0)
            if sf > 300: g['psf'].append(v / sf)
            b = c[ix['Num_Bedrooms']]
            if b: g['beds'][min(int(float(b)), 4)].append(v)
        except: pass
out = {}
for z, g in by.items():
    if len(g['all']) < 20: continue
    q = statistics.quantiles(g['all'], n=4)
    out[z] = {'n': len(g['all']), 'median': round(statistics.median(g['all'])), 'p25': round(q[0]), 'p75': round(q[2]),
              'psf': round(statistics.median(g['psf'])) if g['psf'] else None,
              'beds': {str(k): {'n': len(v), 'median': round(statistics.median(v))} for k, v in g['beds'].items() if len(v) >= 10}}
json.dump(out, open(sys.argv[2], 'w')); print(len(out), 'zips')
