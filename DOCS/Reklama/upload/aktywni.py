import json,csv,sys
U="https://kurs.morzkulc.pl/"
ODZ="Przyjdź sam, poznaj ekipę i naucz się pływać. Po kursie ruszamy dalej na wyjazdy."
GBC="Górskie rzeki, Bałtyk i Czechy. Zacznij od zera i wejdź do świata wypraw."
WEEK="Weekend może wyglądać inaczej. Kajaki, wyjazdy i ludzie, z którymi popływasz dalej."
D={
"F":{"name":"F. Szukasz kursu? Spróbuj kajaka",
 "kw":["kurs wspinaczki trójmiasto","kurs wspinaczki gdańsk","bouldering gdańsk","kurs żeglarski gdańsk","kurs nurkowania gdańsk","kurs sup gdańsk","kurs kitesurfingu zatoka"],
 "ads":[
  {"h":["Nie idzie Ci na ściance?","Chwyty znasz. Czas na wiosło","Woda nie ma chwytów. I dobrze","Kurs kajakowy od zera","Znajdź swoją ekipę","Górskie rzeki i Bałtyk","Cały sprzęt w cenie","Start kursu 1 kwietnia"],
   "d":["Na ściance trzymasz się chwytów. Na rzece czytasz nurt. Kurs kajakowy SKK Morzkulc.",ODZ]},
  {"h":["Szukasz kursu na wodzie?","Żagle, deska? Teraz kajak","Dołącz do kajakowej ekipy","Kajakarstwo od zera","Rzeki. Morze. Wyprawy.","Bez własnego sprzętu","Zapisz się na kurs 2027"],
   "d":["Basen w Gdyni, górskie rzeki, Bałtyk i tor w Czechach. Kurs od zera, sprzęt w cenie.",WEEK]}]},
"G":{"name":"G. Zamiast wypożyczać – naucz się",
 "kw":["wypożyczalnia kajaków gdańsk","wypożyczalnia kajaków trójmiasto","spływ kajakowy kaszuby","spływ kajakowy radunia","kajaki gdańsk"],
 "ads":[
  {"h":["Zamiast pożyczać – naucz się","Nie wypożyczamy. Uczymy","Kajak? Naucz się nim pływać","Kurs kajakowy Trójmiasto","Cały sprzęt w cenie","Start kursu 1 kwietnia"],
   "d":["Nie wypożyczamy kajaków – uczymy pływać. Basen, górskie rzeki i Bałtyk, sprzęt w cenie.","Zamiast wypożyczać kajak na jeden spływ, naucz się nim pływać. Kurs od 1 kwietnia 2027."]},
  {"h":["Spływ to dopiero początek","Nie dryfuj. Steruj","Znajdź swoją ekipę","Górskie rzeki i Bałtyk","Kajakarstwo od zera","Po kursie pływamy dalej"],
   "d":[ODZ,GBC]}]}}
NEG=["dzieci","kolonie","obóz","praca","instruktor","patent","egzamin","sklep","kupię","allegro","olx","używany","cena kajaka","dmuchany","wędkarski"]
bad=[(x,len(x)) for g in D.values() for a in g["ads"] for x in a["h"] if len(x)>30]+[(x,len(x)) for g in D.values() for a in g["ads"] for x in a["d"] if len(x)>90]
print("bad:",bad)
json.dump({"groups":D,"neg":NEG},open("aktywni.json","w",encoding="utf-8"),ensure_ascii=False,indent=1)
