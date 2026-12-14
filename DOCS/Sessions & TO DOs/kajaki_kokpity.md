# Kajaki i fartuchy: rozmiary decków PeakUK

Stan po syncu 13.12.2026. Logika: `public/core/cockpit_size.js`, testy: `functions/test/cockpit_size.test.ts`.
14.12.2026: migracja z kodów Palma R2–R6 na nazwy PeakUK, bo tymi nazwami posługują się członkowie. Decyzja użytkownika: granice PeakUK, w interfejsie tylko nazwa.

## Rozmiarówka (peakuk.com, Whitewater Deck)

| Deck | Długość kokpitu (cm) | Szerokość (cm) | Obwód elipsy (cm) | Kolor |
|---|---|---|---|---|
| Freestyle | 82–88 | 47–51 | 206–222 | niebieski |
| Key | 86–92 | 51–55 | 219–235 | zielony |
| Big | 89–95 | 51–55 | 224–240 | pomarańczowy |
| Huge | 94–100 | 53–57 | 235–251 | czerwony |

## Reguła

| Co | Jak |
|---|---|
| Kajak: pasujące decki | obwód kokpitu w zakresie decku **i** długość w [min, max). Górna granica otwarta: Machete/Rocky 92x50 → tylko Big (Lettmann: Bighole; zgłoszenie: Key nie wchodzi) |
| Kajak: plakietka | z pasujących ten o najbliższym środku zakresu obwodu; brak pasujących → najmniejszy deck, którego zakres długości obejmuje kokpit; poniżej tabeli → Freestyle, powyżej → Huge |
| Fartuch, wymiar na płasko | obsługuje kokpity o obwodzie [P, P/0,83] (reguła przymiarki 83–100%); plakietka = deck o środku najbliżej środka tego zakresu; „pasuje też” = decki, których zakres nachodzi |
| Fartuch, nazwa w arkuszu | „Big”, „bigdeck” → Big; „Key”, „keyhole” → Key; „Huge”, „super…” → Huge; „Freestyle”, „small” → Freestyle |
| Bez zmian | lista „Pasujące fartuchy” przy kajaku (realne wymiary, obwód 83–100%) |

## Kajaki klubowe (bez prywatnych i kanadyjek)

| Deck | Szt. | Kajaki (nr), w nawiasie gdy pasują 2 decki |
|---|---|---|
| Freestyle | 31 | 1 SeaLion, 2 Diesel 70, 4 Alpin, 5 SeaLion LV, 6 Switch, 7 SeaLion LV, 11 Ammo M, 12 Chopper, 13 Diablo, 19, 20, 21 Canion, 24 Antix S, 25 Gliss, 29 GT, 31 Alpin, 34 Diablo, 35 RPM, 36 Redline, 37 4-20, 39 Diesel 80, 50 Eagle, 51 Seayak, 55 G-Force, 57 Diesel 70, 58 Diesel 75, 60 Granate M, 61 Infrared, 62 Dynamo, 63 Bert (Freestyle/Key), 65 AllStar (Freestyle/Key) |
| Key | 9 | 3 Kendo, 9 Speedo, 15 Salto, 26 Antix 1.0 (Key/Big), 38 4fun (Key/Big), 44 MX, 45 Diablo 2, 48 Black Jack (Key/Big), 64 Queen of Hearts |
| Big | 13 | 10 Zion, 17 Machete 85, 18 Machete 65, 22 H2 245, 23 H2 255, 28 i 33 Burn M, 32 B-Two L, 49 Rocky M, 53 Burn S, 54 B-Two S, 56 Granate, 59 Rocky L |

Na granicy, wg długości bez dopasowania obwodu: 88x47 Queen of Hearts, 89x45 Salto, 88x46/88x48 nizinne → Key; sea kajaki 81–82 × 44–46 i Dynamo 76x44 → Freestyle.

## Fartuchy neoprenowe (aktywne)

| Deck | XS | S | S/M | M | M/L | L | XL | reg. | brak komina | Razem |
|---|---|---|---|---|---|---|---|---|---|---|
| Freestyle | 4 | 4 | 1 | 8 | 1 | 3 | 2 | – | 2 | 25 |
| Key | – | – | – | 1 | – | – | 1 | 2 | – | 4 |
| Big | – | – | 1 | – | – | 1 | 1 | 1 | 1 | 5 |
| Huge | – | – | – | – | – | – | 1 | – | – | 1 |

Big obejmuje nr 50 „Big” (nazwa w arkuszu, bez wymiaru). Poza tabelą: 11 szmacianych regulowanych.

## Przymiarki 20.10 (T1–T15) a nowe decki

- Wszystkie wyniki zgadzają się z regułą obwodu (`sprayskirtFitsCockpit`), poza T11, jak wcześniej.
- **T4 (70x44 na 88x48) i T13 (65x49 na 89x45):** fartuch ma deck Freestyle, a kajak Key (Key z długości, bo obwód kokpitu jest poniżej zakresu Key). Oba fartuchy pasują na granicy 83%. Lista „Pasujące fartuchy” przy kajaku je pokazuje, plakietki się różnią.

Do sprawdzenia w arkuszu: fartuchy nr 17 (48x46), 36 (48x49), 39 (49x46).
