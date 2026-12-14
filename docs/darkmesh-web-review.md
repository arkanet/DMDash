# DarkMesh Web · confronto per la revisione

Base [main al commit 626b58a](https://github.com/arkanet/DMDash/commit/626b58a9f22e522721fc177775a58e0b86a15a6e). Le due versioni usano gli stessi tre profili di esempio, lo stesso tema scuro e la lingua italiana. Nomi, indirizzi e traffico radio nelle schermate sono simulati.

## Home

| Vista | Prima | Branch di aggiornamento |
| --- | --- | --- |
| Desktop, 1280 px | ![Home desktop originale](darkmesh-web/base1280.png) | ![Nuova home desktop](darkmesh-web/web1280.png) |
| Mobile, 390 px | ![Home mobile originale](darkmesh-web/base390.png) | ![Nuova home mobile](darkmesh-web/web390.png) |

| Area | Cosa verificare |
| --- | --- |
| Connessioni | Cercare un nome o un indirizzo, filtrare per trasporto, alternare elenco e griglia e ricaricare. La vista scelta resta salvata. |
| Bluetooth | L'elenco dei dispositivi già autorizzati dipende dal supporto del browser per Web Bluetooth e `getDevices()`. Resta disponibile la selezione manuale. |
| Strumenti | Aprire Web Flasher e Guida. In fondo alla home [QRMesh](https://allqrmesh.vercel.app/) e [MeshNode](https://meshnode.vercel.app/) si aprono in una nuova scheda. |
| Tema | Controllare contrasto di messaggi, stati e comandi in tema chiaro e scuro. Il riferimento è [DarkMesh Android](https://github.com/emp3r0r7/DarkMesh/tree/4b6a88e). Il browser gestisce la priorità del collegamento Bluetooth. |

## Nodi e Local Mesh Discovery

| Nodi · attività RX negli ultimi 60 secondi | Dashboard · risultati della sessione |
| --- | --- |
| ![Attività RX](darkmesh-web/nodes.png) | ![Ascolto interrotto e storico](darkmesh-web/results.png) |

1. Aprire **Dashboard → Local Mesh Discovery** senza selezionare preset. L'ascolto usa la configurazione corrente, compresi i canali privati, senza scrivere sulla radio. Il conteggio esclude pacchetti locali e MQTT e distingue duplicati e nodi segnalati via NeighborInfo.
2. Per confrontare i preset, usare una radio di prova con CH0 pubblico predefinito, regione impostata, preset attivo, nessuna frequenza forzata e nessuna modifica in sospeso. Selezionare due profili e confermare. Durante il cambio la radio usa lo slot automatico, disabilita TX e può riavviarsi. La scansione considera solo CH0. Non modificare la configurazione nel frattempo.
3. Provare sia fine sessione sia **Interrompi**. Controllare preset, slot, regione e TX dopo la riconnessione. In caso di timeout, ricollegare **lo stesso nodo nello stesso browser** e usare il ripristino proposto. Finché il ripristino non è confermato, la radio può restare su un altro preset con TX disabilitato. Non cancellare i dati del sito durante il recupero.
4. Confrontare i risultati per nodi distinti, NeighborInfo, pacchetti e mediane SNR/RSSI. ChUtil e AirUtil TX richiedono almeno due campioni validi per mittente. Le ultime dieci sessioni per nodo restano nel browser. Il JSON può contenere identificativi e coordinate. I testi dei messaggi sono esclusi.

L'adattamento dei flussi [Android](https://github.com/meshtastic/Meshtastic-Android/tree/3eb311e) e [Apple](https://github.com/meshtastic/Meshtastic-Apple/tree/afc1760) offre sette preset pubblici. I canali personalizzati rimangono in sola lettura. Non sono inclusi cambi automatici di chiavi private o annunci di reti personalizzate.

## Web Flasher

![Preparazione del firmware Heltec V4](darkmesh-web/flasher.png)

- **Sorgente** — Il catalogo usa le [release DarkMesh](https://github.com/emp3r0r7/DarkMesh-Firmware/releases) consultate dal [sito firmware](https://emp3r0r7.github.io/DarkMesh-Firmware/). Selezionare scheda e versione. Il server Vite o Vercel scarica lo ZIP attraverso `/api/firmware`. Su hosting statico usare **Download ZIP** e aprire il file in locale. Il catalogo può includere schede prive di un BIN ESP32 compatibile.
- **Controlli** — Con una release selezionata vengono verificati dimensione e SHA-256 dello ZIP. Per il BIN applicativo si verificano formato e hash incorporato. Per file locali senza catalogo verificare separatamente la provenienza. Il controllo del chip non distingue schede diverse con lo stesso SoC.
- **Aggiornamento** — Salvare prima configurazione e chiavi. Usare Chrome o Edge desktop via HTTPS o localhost. Liberare la porta USB, verificare modello e revisione, poi confermare. Sono gestiti ESP32, S2, S3, C3 e C6 con partizione OTA_0 non cifrata a `0x10000` e spazio sufficiente. La scrittura risparmia le altre partizioni e viene riletta per il confronto SHA-256. Verificare anche la versione dopo il riavvio.
- **Limiti** — Niente installazione iniziale, cancellazione totale, immagini factory, filesystem o UF2 nel flusso integrato. Per gli altri casi seguire le istruzioni della scheda e del firmware scelto. Sono disponibili collegamenti al [flasher Meshtastic](https://flasher.meshtastic.org/) e ai due progetti firmware. Riferimenti tecnici [DarkMesh 2.7.26-darkmesh](https://github.com/emp3r0r7/DarkMesh-Firmware/tree/2871161) e [Meshtastic Web Flasher](https://github.com/meshtastic/web-flasher/tree/c6e0b6d).

## Verifiche prima del merge

| Prova | Esito |
| --- | --- |
| Lint, formattazione, TypeScript, build web e PWA | Superati in locale |
| Test del workspace | 496 superati in 70 file, inclusi timeout, cambio radio, ZIP non valido e scrittura seriale simulata |
| Chromium desktop e mobile emulato | Verificati home, collegamenti, filtri, viste, attività RX e risultati con dati di prova |
| [Heltec V4 v2.7.26.2871161](https://github.com/emp3r0r7/DarkMesh-Firmware/releases/tag/v2.7.26.2871161) | ZIP reale scaricato anche via endpoint locale. SHA-256 dello ZIP `cc47ce840d05e6bfc9d10bb1b3b359bd29b3fd06065f48d58d97eafb8243426e`. BIN estratto e verificato, nessuna scrittura fisica |
| Radio reale | Da provare su banco con BLE e USB, inclusi cambio preset, interruzione, recupero, flash e riavvio |
| Compatibilità DarkMesh | Da verificare su hardware anche messaggi, amministrazione remota, beacon e ripresa delle automazioni. Build iOS nativa non eseguita |

Il workflow di validazione GitHub esclude le bozze. Il passaggio a **Ready for review** abilita la verifica remota.
