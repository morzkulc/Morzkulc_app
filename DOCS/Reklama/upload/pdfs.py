import csv,json,html
E=html.escape
CSS="""<style>
@page{size:A4;margin:14mm 14mm 16mm}
body{font:10.5pt/1.4 "Segoe UI",Arial,sans-serif;color:#142430;margin:0}
h1{break-after:avoid;font-size:19pt;color:#0b3d5c;margin:0 0 2mm}
h2{break-after:avoid;page-break-after:avoid;font-size:12.5pt;color:#0b3d5c;margin:6mm 0 2mm;border-bottom:1px solid #c9d6de;padding-bottom:1mm}
.sub{color:#5a6b76;margin:0 0 4mm}
.status{display:inline-block;background:#fbf1df;color:#7a4700;font-weight:600;padding:1.5mm 3mm;border-radius:2mm;margin-bottom:3mm}
table{border-collapse:collapse;width:100%;margin:1mm 0;page-break-inside:auto}
tr{page-break-inside:avoid}
th,td{border:1px solid #d9e1e5;padding:1.5mm 2mm;text-align:left;vertical-align:top}
th{background:#e3edf3;font-weight:600}
td.k{width:30%;font-weight:600}
.small{font-size:9pt;color:#5a6b76}
ul{margin:1mm 0;padding-left:5mm}
.dec{border-left:3px solid #9a5b00;background:#fbf8f2;padding:2mm 4mm;margin-top:3mm}
.pb{page-break-before:always}
h3{font-size:11pt;margin:3mm 0 1mm;break-after:avoid}
.chip{display:inline-block;border:1px solid #c9d6de;border-radius:1.5mm;padding:.3mm 1.6mm;margin:.4mm .5mm;font-size:9.5pt}
</style>"""
def page(title,body): return f'<!doctype html><html lang="pl"><head><meta charset="utf-8"><title>{E(title)}</title>{CSS}</head><body>{body}</body></html>'
def kv(rows): return "<table>"+"".join(f"<tr><td class=k>{E(a)}</td><td>{b}</td></tr>" for a,b in rows)+"</table>"
def chips(xs,pre=""): return "".join(f'<span class=chip>{E(pre+x)}</span>' for x in xs)
def adtable(ads):
    return "<table><tr><th style='width:9%'>Reklama</th><th style='width:38%'>Nagłówki (≤30 znaków)</th><th>Opisy (≤90 znaków)</th></tr>"+"".join(
        f"<tr><td><b>{E(n)}</b></td><td>{'<br>'.join(map(E,h))}</td><td>{'<br><br>'.join(map(E,d))}</td></tr>" for n,h,d in ads)+"</table>"

# ---------- Kampania 1 ----------
rows=list(csv.DictReader(open("kampania_v2_upload.csv",encoding="utf-8")))
groups={}; ads=[]
for r in rows:
    g=r["Ad group"]
    if r["Keyword"]:
        groups.setdefault(g,{"kw":[],"url":""})["kw"].append(r["Keyword"]+(" [dokładne]" if r["Criterion Type"]=="Exact" else ""))
    if r["Ad type"]:
        h=[r[f"Headline {i}"] for i in range(1,16) if r[f"Headline {i}"]]
        d=[r[f"Description {i}"] for i in range(1,5) if r[f"Description {i}"]]
        groups.setdefault(g,{"kw":[],"url":""})["url"]=r["Final URL"].replace("https://","")
        ads.append((g,h,d))
stable=[];cnt={}
for g,h,d in ads:
    if "W 2027 przeżyj więcej" in h: continue
    L=g[0]; cnt[L]=cnt.get(L,0)+1; stable.append((f"{L}{cnt[L]}",h,d))
WAVES=[("Grudzień","W przyszłym roku rób więcej",["W 2027 przeżyj więcej","Weekend może wyglądać inaczej","Rzeki. Morze. Nowa ekipa.","Weekendy na wodzie","Dołącz do Morzkulca"],["Zaplanuj wiosnę inaczej. Górskie rzeki, Bałtyk, wyjazdy i ludzie, z którymi zostaniesz.","Zaplanuj wiosnę inaczej. Nowy sport, aktywne wyjazdy i ekipa, z którą popłyniesz dalej."]),
("Styczeń","Nie kolejne postanowienie. Nowy sport.",["Nowy rok. Nowa przygoda.","Znajdź swoją ekipę","W 2027 ruszaj na wodę"],["Przyjdź sam. Naucz się kajakarstwa od zera i poznaj ludzi, z którymi popłyniesz dalej."]),
("Luty","Znajdź ekipę na więcej niż kurs",["Weekendy z ekipą na wodzie","Po kursie pływamy dalej","Dołącz do Morzkulca"],["Kurs się kończy, ekipa zostaje. Treningi, weekendowe wyjazdy i wspólne wyprawy."]),
("Marzec","Tej wiosny rusz na wodę",["Startujemy 1 kwietnia","Górskie rzeki czekają","Ostatnie tygodnie zapisów"],["Baseny, rzeki, Bałtyk i Czechy. Dołącz do ekipy przed startem kursu 1 kwietnia."])]
SL=[("Program kursu","Basen, rzeki, Bałtyk i Czechy · Kajakarstwo górskie i morskie","/#program"),("Poznaj ekipę","Instruktorzy i klubowicze · Ludzie, z którymi popłyniesz","/poznaj"),("Kalendarz wyjazdów","Terminy basenów i wyjazdów · Start kursu 1 kwietnia 2027","/#harmonogram"),("Cena kursu","Sprzęt, noclegi i NNW w cenie · Szkolenie i transport na wyjazdy","/#cena"),("Zapisz się","Zapisy do 1 kwietnia 2027 · Możesz przyjść sam","/zapis")]
NEG1=["wypożyczalnia","wypożyczenie","spływ","spływy","sklep","kupię","cena kajaka","allegro","olx","używany","praca","instruktor","patent","dmuchany","wędkarski","dzieci","kolonie","obóz"]
b=f"""<h1>Kampania Google Ads: Kurs Kajakarstwa 2027</h1>
<p class=sub>SKK Morzkulc · Google Ad Grants · wersja 2 po uwagach Zarządu · 1.12.2026</p>
<span class=status>Gotowa w koncie Google Ads · WSTRZYMANA · wszystkie 15 reklam zatwierdzone przez Google</span>
{kv([("Cel","Zapisy na Kurs 2027 (liczba miejsc ograniczona)"),("Obietnica","Nie tylko kurs. Ekipa, wyprawy i historie, które przeżywasz naprawdę."),("Kolejność komunikatów","ekipa → wyprawy → umiejętność → niski próg → cena (cena tylko na stronie, pod linkiem „Cena kursu”)"),
("Okres","od uruchomienia do 1.04.2027 (wcześniej, jeśli miejsca się skończą)"),("Koszt dla klubu","0 zł — grant Google Ad Grants (limit 329 USD/dzień na całe konto)"),
("Kto zobaczy","wyszukiwarka Google; osoby w promieniu 40 km od Gdańska; wiek 18–34 i nieznany (cel 20–35)"),("Strona docelowa","kurs.morzkulc.pl (przebudowana 1.12 w tej samej kolejności komunikatów)"),
("Mierzymy","wysłany zapis na kurs, kliknięcie maila/telefonu szkoleniowca; tylko po zgodzie na cookies")])}
<h2>Grupy reklam i słowa kluczowe</h2>
<table><tr><th style='width:26%'>Grupa</th><th>Słowa kluczowe (fraza)</th><th style='width:22%'>Strona</th></tr>{"".join(f"<tr><td><b>{E(g)}</b></td><td>{chips(v['kw'])}</td><td class=small>{E(v['url'])}</td></tr>" for g,v in groups.items())}</table>
<p class=small>Wykluczenia (reklama się nie pokaże): {E(", ".join(NEG1))}.</p>
<h2>Reklamy stałe</h2>
<p class=small>Google składa reklamę z puli: pokazuje do 3 nagłówków i 2 opisów naraz.</p>
{adtable(stable)}
<h2>Reklamy sezonowe (trzecia reklama w każdej grupie, wymiana 1. dnia miesiąca)</h2>
<table><tr><th style='width:20%'>Miesiąc</th><th style='width:35%'>Nagłówki</th><th>Opisy</th></tr>{"".join(f"<tr><td><b>{E(m)}</b><br><span class=small>{E(t)}</span></td><td>{'<br>'.join(map(E,h))}</td><td>{'<br><br>'.join(map(E,d))}</td></tr>" for m,t,h,d in WAVES)}</table>
<p class=small>W każdej grupie do nagłówków fali dochodzi nagłówek główny grupy (np. „Kurs kajakarstwa górskiego”).</p>
<h2>Pod reklamą</h2>
<table><tr><th style='width:22%'>Link</th><th>Opis</th><th style='width:16%'>Adres</th></tr>{"".join(f"<tr><td><b>{E(a)}</b></td><td>{E(c)}</td><td class=small>{E(u)}</td></tr>" for a,c,u in SL)}</table>
<p>Objaśnienia: {chips(["Sprzęt w cenie","Możesz przyjść sam","5 wyjazdów","Po kursie klub"])}</p>
<div class=dec><b>Do decyzji Zarządu:</b> akceptacja tekstów i uruchomienie kampanii.<br><span class=small>Warunek techniczny przed startem: zapisy na kurs otwarte w systemie (dziś strona pokazuje „Zapisy wkrótce”).</span></div>"""
B1=b
open("../01.12_Kampania_Kurs_2027_Zarzad.html","w",encoding="utf-8").write(page("Kampania Google Ads – Kurs Kajakarstwa 2027",b))

# ---------- Kampania Aktywni ----------
A=json.load(open("aktywni.json",encoding="utf-8"))
G=A["groups"]; aads=[]
for L,g in G.items():
    for i,a in enumerate(g["ads"],1): aads.append((f"{L}{i}",a["h"],a["d"]))
b=f"""<h1>Kampania Google Ads: Aktywni</h1>
<p class=sub>SKK Morzkulc · Google Ad Grants · kampania dodatkowa do Kursu 2027 · 1.12.2026</p>
<span class=status>Przygotowana w koncie Google Ads · WSTRZYMANA · do akceptacji Zarządu</span>
{kv([("Cel","Zapisy na Kurs 2027 od osób, które szukają aktywności, ale jeszcze nie kajaków"),("Pomysł","F: ktoś szuka kursu wspinaczki, żeglarstwa, nurkowania → „spróbuj kajaka”. G: ktoś szuka wypożyczalni lub spływu → „zamiast pożyczać, naucz się”."),
("Ton","lżejszy, z przymrużeniem oka; żart tylko z czytelnika, bez nazw innych firm i bez sugestii, że są gorsze; jasno: nie wypożyczamy"),
("Okres","F: od uruchomienia do 1.04.2027 · G: od 1.03.2027 do 1.04.2027 (zimą prawie nikt nie szuka spływów)"),
("Ustawienia","jak kampania główna: wyszukiwarka, 40 km od Gdańska, wiek 18–34 i nieznany, te same linki i objaśnienia, strona kurs.morzkulc.pl"),
("Budżet","do 50 USD/dzień z tego samego grantu (0 zł dla klubu); mniejszy limit, żeby nie zabierał budżetu kampanii głównej"),
("Ryzyko","osoby szukające innych sportów klikają rzadziej; Ad Grants wymaga min. 5% klikalności na koncie. Hasła poniżej 3% po tygodniu wyłączamy.")])}
<h2>Grupy reklam i słowa kluczowe</h2>
<table><tr><th style='width:30%'>Grupa</th><th>Słowa kluczowe (fraza)</th></tr>{"".join(f"<tr><td><b>{E(g['name'])}</b></td><td>{chips(g['kw'])}</td></tr>" for g in G.values())}</table>
<p class=small>Wykluczenia: {E(", ".join(A["neg"]))}.</p>
<h2 style="page-break-before:always">Reklamy</h2>
{adtable(aads)}
<p>Pod reklamą: Program kursu · Poznaj ekipę · Kalendarz wyjazdów · Cena kursu · Zapisz się. Objaśnienia: {chips(["Sprzęt w cenie","Możesz przyjść sam","5 wyjazdów","Po kursie klub"])}</p>
<div class=dec><b>Do decyzji Zarządu:</b> akceptacja tekstów i uruchomienie (F od razu z kampanią główną, G od 1 marca).</div>"""
B2=b
open("../01.12_Kampania_Aktywni_Zarzad.html","w",encoding="utf-8").write(page("Kampania Google Ads – Aktywni",b))
print("ok", len(stable), len(aads))

kw1=sum(len(v["kw"]) for v in groups.values()); kw2=sum(len(g["kw"]) for g in G.values())
def kwcell(items): return "<br>".join(f"<b>{E(n)}</b>: "+E(", ".join(dict.fromkeys(k.replace(" [dokładne]","") for k in kws))) for n,kws in items)
S=f"""<h1>Kampanie Google Ads SKK Morzkulc — podsumowanie</h1>
<p class=sub>Google Ad Grants · do akceptacji Zarządu · 1.12.2026 · obie kampanie są WSTRZYMANE do decyzji</p>
<table><tr><th style='width:16%'></th><th style='width:42%'>1. Kurs Kajakarstwa 2027</th><th>2. Kurs 2027 – Aktywni</th></tr>
<tr><td class=k>Cel</td><td>zapisy na Kurs 2027 od osób, które szukają kursu kajakowego</td><td>zapisy na Kurs 2027 od osób, które szukają innej aktywności (wspinaczka, żagle, nurkowanie, wypożyczalnia, spływ)</td></tr>
<tr><td class=k>Budżet</td><td>do 329 USD/dzień (limit grantu)</td><td>do 50 USD/dzień</td></tr>
<tr><td class=k>Koszt dla klubu</td><td colspan=2>0 zł — grant Google Ad Grants (do 10 000 USD/mies. na całe konto; niewykorzystane przepada)</td></tr>
<tr><td class=k>Okres</td><td>od uruchomienia do 1.04.2027</td><td>F: od uruchomienia do 1.04.2027 · G: 1.03–1.04.2027</td></tr>
<tr><td class=k>Grupy reklam</td><td>5 grup, 15 reklam (2 stałe + 1 sezonowa w grupie)</td><td>2 grupy, 4 reklamy</td></tr>
<tr><td class=k>Słowa kluczowe</td><td class=small>{kwcell([(g, v["kw"]) for g,v in groups.items()])}</td><td class=small>{kwcell([(g["name"], g["kw"]) for g in G.values()])}</td></tr>
<tr><td class=k>Wspólne założenia</td><td colspan=2>Tylko wyszukiwarka Google · osoby w promieniu 40 km od Gdańska · wiek 18–34 i nieznany (cel 20–35) · strona docelowa kurs.morzkulc.pl · komunikacja: ekipa → wyprawy → umiejętność → niski próg → cena (cena tylko na stronie) · bez tekstów generowanych automatycznie przez Google · mierzymy tylko zapisy i kontakt, po zgodzie na cookies · raport co miesiąc</td></tr>
<tr><td class=k>Warunki Ad Grants</td><td colspan=2>klikalność konta min. 5% miesięcznie (hasła poniżej 3% wyłączamy) · min. 1 konwersja miesięcznie · min. 2 grupy i 2 reklamy w grupie</td></tr>
<tr><td class=k>Do decyzji</td><td colspan=2>akceptacja tekstów i uruchomienie obu kampanii · warunek: zapisy otwarte w systemie (dziś strona pokazuje „Zapisy wkrótce”)</td></tr>
</table>"""
B1c=B1.replace("<h1>","<div class=pb></div><h1>",1); B2c=B2.replace("<h1>","<div class=pb></div><h1>",1)
open("../01.12_Kampanie_Google_Ads_Zarzad.html","w",encoding="utf-8").write(page("Kampanie Google Ads SKK Morzkulc",S+B1c+B2c))
print("combined ok")
