# Unfairbook

Önálló, magyar nyelvű webalkalmazás beszélgetések rögzítésére és kiegyensúlyozott, szövegalapú elemzésére. A Fairbookból nem használ kódot, adatot vagy komponenst.

## Architektúra

- **Felület:** React + TypeScript + Vite; fejlesztéskor a Vite az API-ra proxyzza a `/api` kéréseket.
- **Szerver:** Express + TypeScript, ugyanaz szolgálja ki a felépített felületet és a JSON API-t.
- **Adattárolás:** helyi SQLite (`data/unfairbook.db` alapértelmezés), saját Person, Conversation, Round és Annotation táblákkal. Egy Round egy időrendi thread-elemet jelent, saját beszélővel és forráslinkekkel. Az elemzési futások külön táblában őrzik a promptot, a modellt, a választ és az önkritikát.
- **AI:** konfigurálható OpenAI-kompatibilis Chat Completions végpont. A kulcsot a szerver SQLite-adatbázisban tárolja, és nem adja vissza a böngészőnek. A pontos, teljes prompt minden futás részeként mentődik; futtatás előtt szerkeszthető, külső AI-hoz másolható, más modellel újra felhasználható.

Egy beszélgetés a főszereplő adatlapja alatt található, de minden thread-elem bármelyik felvitt személyhez rendelhető. Az annotációk egyedi üzenethez kötődnek, idézetük ellenőrződik az eredeti szöveggel szemben. Az alkalmazás induláskor a korábbi, kétoldalú fordulókat külön thread-elemekre migrálja, és megőrzi a régi elemzéseket. A prompt a bizonyítható probléma és a vitatható értelmezés elkülönítését, azonos mércét minden résztvevőnek, a bizonytalanság jelzését, valamint az elemzés saját kritikáját kéri.

Az elemzés futása alatt határozatlan folyamatjelző látható, mert a szolgáltatók nem közölnek megbízható előrehaladást. Az eredmény a kiemelt idézeteket és kibontható értékeléseket helyezi előtérbe; a teljes thread és a mentett prompt továbbra is megnyitható. A modell kérésében a hőmérséklet nincs megadva, így az adott modell alapértéke érvényesül.

## Fejlesztői indítás

Szükséges: Node.js 22+ és npm.

```bash
npm install
npm run dev
```

Nyisd meg a Vite által jelzett címet (alapesetben `http://localhost:5173`). A **Beállítások** alatt add meg a szolgáltató nevét, az API-alapcímet, a modellazonosítót és az API-kulcsot. Az alapcím lehet például `https://api.openai.com/v1`; az alkalmazás a `/chat/completions` végpontot automatikusan hozzáfűzi. Az API-kulcs üresen hagyva változatlan marad.

Az adatok alapértelmezés szerint a projekt `data/unfairbook.db` fájljába kerülnek. Más útvonalhoz indítás előtt állítsd be a `DATABASE_PATH` környezeti változót. Az alkalmazás 600-as jogosultságot ad az adatbázis- és SQLite naplófájloknak, valamint 077-es umaskot használ.

## Build és futtatás

```bash
npm run build
npm start
```

Alapértelmezésben az alkalmazás a `http://localhost:3000` címen érhető el. A port a `PORT` környezeti változóval állítható.

## Telepítés az un.fairbook.hu domainre

1. Irányítsd a domain DNS-rekordját a szerverre.
2. Építsd le és indítsd el az alkalmazást a fenti parancsokkal; futtasd tartós szolgáltatásként (például systemd-vel).
3. Állíts be HTTPS-t végző reverse proxyt, és továbbítsd a forgalmat a `localhost:3000` címre.
4. Éles környezetben kötelező az alkalmazásszintű HTTP Basic Auth:

```bash
NODE_ENV=production
APP_USERNAME=valasztott-felhasznalonev
APP_PASSWORD=eros-egyedi-jelszo
DATABASE_PATH=/var/lib/unfairbook/unfairbook.db
PORT=3000
```

Az `APP_USERNAME` és `APP_PASSWORD` változót együtt kell megadni; éles módban ezek nélkül a szerver nem indul el. Ne tedd a jelszót verziókezelésbe. A SQLite-adatbázis az API-kulcsot is tárolja: a fájlhoz csak a szolgáltatás felhasználója férjen hozzá, és a biztonsági mentéseit ugyanilyen körültekintéssel kezeld.

## Ellenőrzés

```bash
npm test
npm run build
```
