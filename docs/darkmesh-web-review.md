# DarkMesh Web · confronto per la revisione

Base [main al commit 626b58a](https://github.com/arkanet/DMDash/commit/626b58a9f22e522721fc177775a58e0b86a15a6e). Le schermate usano il tema scuro e la lingua italiana. Profili, porte seriali, volumi USB e traffico radio sono simulati. I file applicativi provengono dalle release reali. [Apri la preview del branch](https://dmdash-git-upgrade-darkmesh-web-4rkanet.vercel.app/).

## Home

Il pulsante **iOS** con icona di download è centrato nell’intestazione, tra il marchio DarkMesh e il selettore della lingua. Apre la pagina di installazione. Il collegamento Demo è stato rimosso. I sette pulsanti in fondo alla home terminano con **BLOG** e **MAPS**. Su mobile MAPS occupa da solo tutta l’ultima riga.

| Prima versione della PR | Versione attuale |
| --- | --- |
| ![Home desktop con link testuali](darkmesh-web/web1280.png) | ![Home con iOS centrato e sette collegamenti](darkmesh-web/buttons1280.png) |
| ![Link su mobile](darkmesh-web/web390.png) | ![Pulsanti su mobile](darkmesh-web/buttons390.png) |

<details>
<summary>Home senza radio salvate e confronto con main</summary>

![Nessuna radio salvata](darkmesh-web/empty.png)

| main a 1280 px | main a 390 px |
| --- | --- |
| ![Desktop originale](darkmesh-web/base1280.png) | ![Mobile originale](darkmesh-web/base390.png) |

</details>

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

| Prima versione della PR | Versione attuale |
| --- | --- |
| ![Aggiornamento ESP32](darkmesh-web/flasher.png) | ![BIN Heltec V4 trascinato nella pagina](darkmesh-web/drop.png) |
| **XIAO nRF52840** rilevato sulla porta USB | **RAK4631** selezionato dal volume UF2 |
| ![Rilevamento USB e ingresso in DFU](darkmesh-web/usb.png) | ![Board-ID, SoftDevice e copia UF2](darkmesh-web/nrf.png) |

<details>
<summary>Flasher su schermo da 390 px</summary>

![XIAO su mobile](darkmesh-web/mob.png)

</details>

### Formati e controlli

Il catalogo visualizza il nome atteso prima del download. Per un file locale, trascinarlo nell'area tratteggiata oppure fare clic per sfogliare. Un file per volta, massimo 16 MiB. Il riepilogo indica nome, sorgente, chip, dimensione e SHA-256. Verificare sempre modello, revisione e provenienza. Un hash calcolato localmente da solo non certifica l'autore.

| Scheda | Esempio di applicazione accettata | Percorso |
| --- | --- | --- |
| Heltec V4 | `firmware-heltec-v4-2.7.26.2871161.bin` | ESP-IDF, intestazione 0xE9 e SHA-256 incorporato. Aggiornamento OTA_0 a 0x10000 |
| RAK4631 | `firmware-rak4631-2.7.26.2871161.uf2` | nRF52840, S140 6.1.x, partenza 0x26000 |
| XIAO nRF52840 Kit | `firmware-seeed_xiao_nrf52840_kit-2.7.26.2871161.uf2` | nRF52840, S140 7.3.x, partenza 0x27000 |
| Raspberry Pi Pico | `firmware-pico-2.7.26.54e0d8d.uf2` | RP2040, modalità BOOTSEL |

- **DarkMesh** usa le [release](https://github.com/emp3r0r7/DarkMesh-Firmware/releases) consultate dal [sito firmware](https://emp3r0r7.github.io/DarkMesh-Firmware/). Vite e Vercel espongono `/api/firmware`. Su hosting statico scaricare lo ZIP e trascinarlo nella pagina. Per una release riconosciuta vengono confrontati dimensione e SHA-256 dello ZIP con GitHub.
- **ZIP locale** richiede una sola applicazione compatibile con il target selezionato. Factory, filesystem, erase, OTA ausiliaria e bootloader restano fuori dal normale aggiornamento. I file nRF usano blocchi UF2 da 512 byte con famiglia, ordine e indirizzi controllati.
- **Meshtastic** espone stable, alpha, nightly e build di PR disponibili. Il flasher verifica target, versione, dimensione e checksum MD5 fornito dal manifest. Le build di PR sono sperimentali e possono scadere. Il test di questo percorso usa un archivio simulato, le PR consultate non offrivano artefatti scaricabili.

### Confronto con il flasher Meshtastic

| Funzione | In DMDash | Limite da considerare |
| --- | --- | --- |
| Rilevamento USB | Richiesta di configurazione locale, target PlatformIO, modello hardware e versione. Ricontrollo della radio prima di DFU e flash sulla porta rilevata | Serve una radio avviata che risponda al protocollo. Le varianti ambigue richiedono scelta manuale. Gli ID 33 e 128 da soli non autorizzano la selezione automatica |
| Unità UF2 | Lettura di `INFO_UF2.TXT`, Board-ID, versione e SoftDevice quando presenti. Ricontrollo prima della copia | Alcuni volumi condividono l'ID. Confermare sempre la variante. Se il browser non offre la scelta della cartella, scaricare il file e copiarlo manualmente |
| nRF52840 | DFU su richiesta dopo il rilevamento seriale, oppure doppio RESET. Copia diretta o download UF2 | La disconnessione durante la chiusura del volume richiede verifica dopo il riavvio |
| Manutenzione UF2 | Download separato delle immagini erase e bootloader disponibili nel manifest, con confronto SHA-256 | Nessuna applicazione automatica delle immagini di manutenzione |
| ESP32, S2, S3, C3 e C6 | Scelta baud, aggiornamento con controllo chip e partizione, avanzamento, rilettura e verifica SHA-256 | La sola corrispondenza del chip non identifica la revisione della scheda |
| Installazione completa ESP32 | Disponibile con manifest Meshtastic e immagini factory, OTA e filesystem coerenti. Richiede conferma e digitazione del target | Cancella anche configurazione e chiavi. Gli ZIP DarkMesh verificati non includono il pacchetto completo richiesto |
| Monitor seriale | Apertura, stop, pulizia e salvataggio degli ultimi 65.536 caratteri a 115200 baud | Chiudere prima della programmazione |
| Altri strumenti | Collegamento al flasher ufficiale con il target selezionato | Provisioning BLE, Fastboot e Rockchip restano esterni |

Riferimenti tecnici [DarkMesh Firmware 2.7.26-darkmesh](https://github.com/emp3r0r7/DarkMesh-Firmware/tree/2871161) e [Meshtastic Web Flasher](https://github.com/meshtastic/web-flasher/tree/c6e0b6d). L'illustrazione della [XIAO](https://github.com/meshtastic/web-flasher/blob/c6e0b6d/public/img/devices/seeed_xiao_nrf52_kit.svg) proviene da Meshtastic Web Flasher, GPL-3.0.

## Verifiche prima del merge

| Prova | Esito |
| --- | --- |
| Workspace | 522 test superati in 73 file. Lint, formato, TypeScript e build PWA superati |
| Chromium | Home verificata a 320, 360, 375, 390, 430, 640, 768, 1024 e 1280 px. Verificati collegamento iOS, larghezza MAPS, filtri, trascinamento BIN e ZIP, preparazione firmware, rilevamento seriale XIAO, comando DFU e copia RAK4631 con periferiche simulate |
| Preview Vercel | Risposte HTTP 200 ZIP per Heltec V4, RAK4631 e XIAO nRF52840 Kit, release DarkMesh v2.7.26.2871161 |
| Controllo separato delle immagini hardware | `node scripts/check-device-images.mjs --strict` rimane rosso. Con le medesime sorgenti, mancano 88 associazioni contro 89 su main. Restano 15 differenze fra enum locali e firmware. Le 62 associazioni esistenti puntano a file presenti |
| Prove fisiche | Da completare su BLE e USB, inclusi ripristino Discovery, DFU, copia UF2, riavvio, controllo versione, aggiornamento ESP32 e regressione delle funzioni DarkMesh. Build iOS nativa non eseguita |

Per il controllo immagini sono stati usati i riferimenti previsti dallo script, DarkMesh 1838541 e 2a1f319 e Meshtastic ca22ccb. Il workflow GitHub di validazione esclude le bozze. Lasciare la PR in bozza fino alla revisione.
