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

## Connessioni e canali

La vista **Elenco** riprende la selezione delle radio di DarkMesh Android. Toccare una riga per collegarsi e **Nessuno (disattiva)** per scollegare la radio attiva mantenendo il profilo. Il pulsante turchese **+** apre la scelta fra Rete, Bluetooth e USB. Su mobile il modulo si apre dal basso, su desktop al centro. Digitando un IP o un nome host sotto l’elenco, la freccia apre il modulo di rete precompilato. Il collegamento parte al salvataggio.

| Prima a 390 px | Dopo a 390 px |
| --- | --- |
| ![Elenco precedente](darkmesh-web/old.png) | ![Radio attiva e pulsante di disconnessione](darkmesh-web/active.png) |
| ![Finestra precedente](darkmesh-web/oldadd.png) | ![Nuovo pannello di connessione](darkmesh-web/add390.png) |
| ![QR allineato a sinistra](darkmesh-web/oldqr.png) | ![QR centrato nella schermata Canali](darkmesh-web/qrmobile.png) |

| Aggiunta della radio su desktop | Esportazione canali su desktop |
| --- | --- |
| ![Pannello di connessione](darkmesh-web/dialogdesktop.png) | ![Canali e codice QR](darkmesh-web/qrdesktop.png) |

Il QR ha un margine bianco uniforme di 12 px. Il codice si riduce quando lo spazio è insufficiente. **Sostituisci** e **Aggiungi** mantengono le rispettive modalità di importazione. I QR nelle immagini usano un canale di esempio.

## Nodi e Local Mesh Discovery

| Nodi · attività RX negli ultimi 60 secondi | Dashboard · risultati della sessione |
| --- | --- |
| ![Attività RX](darkmesh-web/nodes.png) | ![Ascolto interrotto e storico](darkmesh-web/results.png) |

1. Aprire **Dashboard → Local Mesh Discovery** senza selezionare preset. L'ascolto usa la configurazione corrente, compresi i canali privati, senza scrivere sulla radio. Il conteggio esclude pacchetti locali e MQTT e distingue duplicati e nodi segnalati via NeighborInfo.
2. Selezionare due o più preset e la durata di ascolto. Le caselle restano selezionabili anche se la radio non è pronta. La dashboard indica cosa impedisce l’avvio. Servono una radio configurata con CH0 primario, regione e preset standard, senza frequenza forzata né modifiche in sospeso. Confermare la scrittura temporanea e premere **Avvia scansione**. La radio usa lo slot automatico, disabilita TX e può riavviarsi. La scansione conta solo il traffico di CH0. Non modificare la configurazione nel frattempo.
3. Su Web Bluetooth la scansione invia al nodo locale il solo messaggio LoRa `setConfig`. Se la radio resta collegata, la pagina verifica la risposta a una nuova richiesta LoRa tramite identificativo della richiesta, mittente, destinatario e valori ricevuti. L’ascolto parte dopo la conferma di nodo, regione, preset, slot automatico e TX disattivata. Il tempo offline è escluso.
4. Se la radio si riavvia, la pagina si ricollega alla stessa periferica e rilegge la configurazione prima di continuare. Quando disponibili, utilizza gli annunci BLE o l’elenco dei dispositivi autorizzati. Senza entrambe le API, come nel test del 15 dicembre, attende il secondo 22 dalla richiesta prima di riutilizzare la periferica autorizzata. Da quel momento ogni apertura GATT dura al massimo 10 secondi. Dopo un blocco il primo nuovo tentativo parte a distanza di 750 ms, quelli seguenti a 2,5 secondi. Un errore di portata comporta un’attesa di 8 secondi. Il limite complessivo è 60 secondi. Se un’apertura è ancora in corso alla scadenza e la stessa radio è disponibile in memoria senza errori di portata, la pagina esegue un ultimo tentativo automatico di 15 secondi. Il selettore del browser resta chiuso durante tutta la procedura automatica.
5. Se la radio resta irraggiungibile, la finestra si chiude automaticamente dopo altri 45 secondi. Il backup e gli ascolti completati restano nel browser. La scansione interrotta non certifica il ripristino di TX. Durante questi 45 secondi è possibile scegliere volontariamente la stessa radio con **Ricollega e continua**. Il browser richiede un clic per una nuova autorizzazione. **Annulla attesa** interrompe l’attesa del selettore. Le risposte tardive sono ignorate.
   - Se il selettore non compare, usare **Ricarica e ricollega**. La pagina controlla il backup e salva lo storico prima di ricaricare Connessioni nella stessa scheda. Se il controllo fallisce, la pagina resta aperta.
   - In Connessioni premere **Scegli radio Bluetooth** e scegliere la stessa radio. Il nuovo clic richiede al browser la selezione. Una periferica diversa viene rifiutata. Dopo il collegamento controllare il numero di nodo e scegliere **Riprendi** o **Verifica e ripristina**.
   - Il tempo offline resta escluso e il preset già applicato non viene riscritto. **Chiudi e conserva il backup** permette di uscire e riconnettere la radio in seguito. Dopo la chiusura o la ricarica della pagina, ricollegare **lo stesso nodo nello stesso browser e sullo stesso dominio**. Per le nuove scansioni, **Riprendi da 2/4** conserva il primo ascolto completato e ricomincia dal secondo per l’intera durata scelta. Confermare i preset rimanenti. La ripresa richiede la configurazione temporanea verificata, con slot automatico e TX disattivata, e lo storico degli ascolti completati.
6. Per chiudere la scansione usare **Interrompi** durante il test oppure **Verifica e ripristina** dopo il riaggancio. Controllare il messaggio **Ripristino LoRa verificato** con ID nodo, regione, preset, slot e stato TX. A fine sessione la pagina tenta il ripristino automatico del profilo iniziale. Finché il ripristino non è verificato la radio può restare su un altro preset con TX disabilitato. Conservare i dati del sito. Se il backup non contiene un piano valido resta disponibile solo il ripristino. In Web Bluetooth, dopo il riaggancio, la dashboard chiede di nuovo la configurazione LoRa al nodo locale e controlla che la risposta sia relativa alla richiesta. Se la configurazione iniziale prevedeva TX ON e la sola differenza è TX OFF, ripete la scrittura una volta con il backup completo. Una radio inizialmente in TX OFF deve restare in TX OFF. Se la verifica fallisce, conservare il backup e controllare il valore originale mostrato nel pannello prima di riprovare.
   Se il riaggancio finale scade dopo tutti gli ascolti, la pagina conserva lo storico e il backup. Quando la radio torna disponibile, la verifica aggiorna la stessa sessione. Nella stessa scheda del browser, entro cinque minuti dal timeout, è possibile un solo tentativo automatico di correzione di TX. Servono la stessa connessione, lo stesso nodo, il backup originale con TX ON e la conferma locale che il solo valore diverso è TX OFF. Dopo la ricarica della pagina o alla scadenza, usare **Verifica e ripristina** se i valori differiscono.
7. Confrontare i risultati per nodi distinti, NeighborInfo, pacchetti e mediane SNR/RSSI. ChUtil e AirUtil TX richiedono almeno due campioni validi per mittente. Le ultime dieci sessioni per nodo restano nel browser. Il JSON può contenere identificativi e coordinate. I testi dei messaggi sono esclusi.

L'adattamento dei flussi [Android](https://github.com/meshtastic/Meshtastic-Android/tree/3eb311e) e [Apple](https://github.com/meshtastic/Meshtastic-Apple/tree/afc1760) offre sette preset LoRa. Anche con CH0 personalizzato cambiano solo i parametri LoRa. Nome e chiave del canale restano invariati. Lo slot automatico dipende dal nome del canale e la radio potrebbe non ricevere la mesh pubblica. Prima di avviare la scansione su una rete pubblica verificare che CH0 sia il canale pubblico predefinito.

Nel [firmware Meshtastic esaminato](https://github.com/meshtastic/firmware/blob/ca22ccb31a82adc0a566f3bddb49dd9388093d86/src/modules/AdminModule.cpp#L1144-L1146) le modifiche LoRa singole si applicano a caldo. Il [commit di una transazione](https://github.com/meshtastic/firmware/blob/ca22ccb31a82adc0a566f3bddb49dd9388093d86/src/modules/AdminModule.cpp#L495-L501) spegne invece il Bluetooth. Per il cambio di preset locale via BLE, Discovery segue la [scrittura singola del client Android](https://github.com/meshtastic/Meshtastic-Android/blob/3eb311e0decb9ca610fa9f730db38d3aec9bcf75/core/service/src/commonMain/kotlin/org/meshtastic/core/service/AdminControllerImpl.kt#L211-L216). Come il [trasporto Web ufficiale](https://github.com/meshtastic/web/blob/24175ee865caa60a47fc92200702fd56828c0b88/packages/sdk-kmp/src/jsMain/kotlin/org/meshtastic/sdk/js/WebBluetoothTransport.kt#L139-L162), riusa la periferica autorizzata. La politica dei tempi per i riavvii è specifica di Discovery.

Il [firmware 2871161](https://github.com/emp3r0r7/DarkMesh-Firmware/blob/2871161/src/modules/AdminModule.cpp) spegne il Bluetooth prima del riavvio. Per i cambi di preset si conserva il ruolo originale e si disabilita la trasmissione LoRa. CLIENT_HIDDEN consente ancora inoltri locali e altera gli intervalli di trasmissione. Le nuove sessioni salvano la configurazione LoRa completa prima della prima scrittura e la confrontano con la rilettura finale.

La prima connessione carica anche i nodi. Nei riagganci Web Bluetooth di Discovery, compreso il ripristino automatico, la richiesta [want_config_id 69420](https://github.com/emp3r0r7/DarkMesh-Firmware/blob/2871161/src/mesh/PhoneAPI.cpp#L511) evita di riscaricare il database dei nodi. La configurazione è accettata solo se il nuovo collegamento ha consegnato identità, CH0 e LoRa.

Per condividere i soli dati di diagnosi, usare **Esporta diagnostica BLE** in pausa o nello storico. Il file contiene le fasi Bluetooth, l’eventuale ripristino e l’indicazione del completamento degli ascolti, senza ID dei nodi o coordinate. **Export JSON** include anche i risultati completi. La sezione `bluetooth` riporta il preset e la fase (`tune`, `listen`, `restore`). I tempi `ms` decorrono dall’inizio di ogni riaggancio. Cercare `watch-start` per l’avvio della ricerca, `open` per l’apertura, `device-listed` per il dispositivo autorizzato, `advertisement` per l’annuncio, `watch-unavailable` per un browser privo di questa funzione, `gatt-connecting` per la richiesta, `gatt-connected` per il collegamento, `gatt-ready` per i servizi disponibili, `config-started` per i primi dati, `configured` per la configurazione ricevuta, `choice-required` per i ripetuti errori di portata in assenza delle due API di ricerca, `manual` per una riselezione, `timeout` per la scadenza e `paused` per la pausa in attesa di una scelta. La sezione non include indirizzi Bluetooth, chiavi o pacchetti. Il resto del JSON può includere ID e posizioni dei nodi. Il codice `open-polling` indica la lettura diretta. La sezione `restore` registra lo stato TX iniziale (`expectedTx`), quello riletto se disponibile (`observedTx`), l’eventuale secondo tentativo (`retried`) e la verifica finale (`verified`). Se manca `observedTx`, manca la rilettura. Il campo `listeningComplete` indica se tutti gli ascolti sono terminati. Dopo una verifica tardiva (`recovery: late`) o manuale (`recovery: manual`) esportare di nuovo il JSON per leggere il risultato aggiornato.

Nella diagnostica, `lora-write` indica la richiesta di modifica, `live-verified` la rilettura sul collegamento corrente e `boot-wait` l’attesa iniziale senza API di ricerca. `open-interrupted` indica che la riselezione ha interrotto un’apertura GATT, `picker-dismissed` registra **Annulla attesa** nella pagina e `page-reload` la richiesta di ricarica. `cached-retry` indica il tentativo diretto, `picker-requested` la richiesta al browser e `manual` una selezione accettata. In caso di difficoltà controllare `picker-timeout` (tempo scaduto), `picker-cancelled` (annullamento o nessuna scelta), `picker-blocked` (permessi), `picker-mismatch` (periferica diversa) o `picker-failed` (altro errore).

### Prova Bluetooth su macOS

Se il registro mostra insieme `list-unavailable`, `watch-unavailable` e ripetuti `out-of-range` prima di `gatt-connected`, il browser sta riprovando con la periferica in memoria. La scelta manuale richiede un clic. Per collaudare la ricerca automatica in Chrome su Mac si possono abilitare solo le [due funzioni sperimentali di Blink](https://chromium.googlesource.com/chromium/src/+/HEAD/third_party/blink/renderer/platform/runtime_enabled_features.json5) in un profilo di prova separato.

Completare prima il ripristino nel profilo originale, salvare la diagnostica e disconnettere la radio. Backup e cronologia sono locali al profilo e al dominio. Da Terminale avviare Chrome con le [opzioni di Blink](https://chromium.googlesource.com/chromium/src/+/HEAD/third_party/blink/renderer/platform/RuntimeEnabledFeatures.md) e una [cartella dedicata](https://chromium.googlesource.com/chromium/src/+/HEAD/docs/user_data_dir.md).

```bash
open -na "Google Chrome" --args \
  --user-data-dir="$HOME/Library/Application Support/DarkMesh-BLE-Test" \
  --enable-blink-features=WebBluetoothGetDevices,WebBluetoothWatchAdvertisements \
  https://dmdash.arkantiko.com/
```

Associare la stessa radio nel profilo di prova e selezionare due preset da 30 secondi. Prima di avviare, cercare **Ricerca annunci BLE disponibile**. La voce indica che Chrome espone la funzione. Nel registro verificare la ricezione di `advertisement`, la configurazione `configured` per ogni cambio senza `manual` e il ripristino finale con `verified` e TX uguale al valore originale. Un annuncio può mancare anche se la connessione riesce. Tenere la scheda in primo piano e tornare al profilo abituale solo dopo la verifica del ripristino.

## Web Flasher

Su computer, smartphone e tablet il flasher verifica le porte che il browser espone al sito. Il controllo si ripete quando una porta viene collegata o scollegata e quando la finestra torna in primo piano. Non apre la porta e non invia comandi.

- Con almeno una porta collegata e autorizzata compaiono i comandi seriali. L’identificazione della scheda e i controlli prima della scrittura restano necessari.
- Se il browser supporta Web Serial ma manca una porta autorizzata, **Seleziona porta USB** apre la richiesta di autorizzazione. Una lista vuota può indicare anche una radio collegata per la prima volta.
- Se Web Serial è assente o bloccato, i comandi seriali restano nascosti. I download restano disponibili. Il rilevamento dei volumi UF2 dipende separatamente dal supporto del browser alla selezione di cartelle.

### Scelta della scheda e del firmware

Si può scegliere prima la scheda o prima la sorgente. Passando da DarkMesh a Meshtastic e viceversa, il modello resta selezionato. Cambiare sorgente, release o scheda azzera il file preparato e le conferme. Se la variante manca nella release, **Prepara firmware** resta disattivato. Non viene sostituita con una variante simile.

| Meshtastic su desktop | Meshtastic su mobile |
| --- | --- |
| ![Heltec V4 nella release stabile](darkmesh-web/meshtastic.png) | ![Selezione su schermo da 390 px](darkmesh-web/meshtastic390.png) |

Il menu Hardware usa il registro Meshtastic durante il caricamento, poi mostra le varianti ESP32, nRF52840 e RP2040 della release. Restano attivi i vincoli del dispositivo rilevato. Se il manifest manca, si può selezionare la scheda, riprovare, scegliere un’altra versione o caricare un file locale. Il registro da solo non abilita il download.

Vite e Vercel servono i manifest e i file di release e nightly tramite `/api/firmware`. La funzione accetta solo nomi e versioni previsti sui due server Meshtastic e non segue reindirizzamenti. La pagina continua a controllare il modello, la versione e le impronte dei file. Un hosting esclusivamente statico richiede il caricamento locale.

| Prima versione della PR | Versione attuale |
| --- | --- |
| ![Aggiornamento ESP32](darkmesh-web/flasher.png) | ![BIN Heltec V4 trascinato nella pagina](darkmesh-web/drop.png) |
| **XIAO nRF52840** rilevato sulla porta USB | **RAK4631** selezionato dal volume UF2 |
| ![Rilevamento USB e ingresso in DFU](darkmesh-web/usb.png) | ![Board-ID, SoftDevice e copia UF2](darkmesh-web/nrf.png) |

<details>
<summary>Flasher su schermo da 390 px</summary>

![XIAO su mobile](darkmesh-web/mob.png)

</details>

### Heltec Mesh Node T096

![Rilevamento T096 simulato sulla porta USB 239a:4405](darkmesh-web/detect-t096.png)

La [variante DarkMesh](https://github.com/emp3r0r7/DarkMesh-Firmware/blob/28711617ab13e107dd80e897a890090e43aab906/variants/nrf52840/heltec_mesh_node_t096/platformio.ini#L2-L6) e il registro Meshtastic identificano la T096 con il modello 127. In DarkMesh 2.7.26 la [tabella nRF52](https://github.com/emp3r0r7/DarkMesh-Firmware/blob/28711617ab13e107dd80e897a890090e43aab906/src/platform/nrf52/architecture.h#L120-L144) non ha un caso T096 e può inviare [il valore generico 36](https://github.com/emp3r0r7/DarkMesh-Firmware/blob/28711617ab13e107dd80e897a890090e43aab906/src/mesh/generated/meshtastic/mesh.pb.h#L102) nei [metadati](https://github.com/emp3r0r7/DarkMesh-Firmware/blob/28711617ab13e107dd80e897a890090e43aab906/src/main.cpp#L1084).

Con il valore 36, il flasher riconosce la T096 solo quando la radio dichiara esattamente `heltec-mesh-node-t096`. Il solo codice USB `239a:4405` è comune a più modelli. Prima del DFU il flasher ricontrolla numero del nodo, target e ID effettivo. Il volume UF2 `Heltec-T096-v1` viene distinto da quello della T114. [Illustrazione della T096](https://github.com/meshtastic/web-flasher/blob/c6e0b6df23cbfed46dd8a8633aa5ef82a42f9cc7/public/img/devices/heltec-t096.svg) da Meshtastic Web Flasher, GPL-3.0.

#### Riavvio dopo la copia UF2

Se il volume sembra sparire durante la scrittura o la chiusura del file, il flasher prova a rileggere `INFO_UF2.TXT`. Se anche questa lettura segnala la perdita del volume, compare un avviso arancione. Il registro conserva l’errore originale e la fase della copia. Il flasher evita di ripetere la scrittura.

Dopo il riavvio, usa **Rileva via USB** o controlla sulla radio la versione indicata nell’avviso. È quella attesa in base al nome del file UF2. Se coincide, non serve ripetere il flash.

![Avviso su desktop](darkmesh-web/uf2-reboot.png)

![Avviso su mobile a 390 px](darkmesh-web/uf2-reboot390.png)

Se l’unità risponde ancora, l’errore resta rosso. Lo stesso vale per permessi negati, spazio insufficiente ed errori precedenti alla scrittura.

### Heltec V4 · ESP32-S3

| Erase device e conferme | Registro durante la scrittura simulata |
| --- | --- |
| ![Heltec V4 con ZIP DarkMesh e cancellazione selezionata](darkmesh-web/heltec.png) | ![Log esptool su mobile](darkmesh-web/terminal.png) |

| Punto 3 · impostazioni iniziali | Punto 3 · cancellazione e verifica rapida su mobile |
| --- | --- |
| ![Opzioni dopo aver preparato lo ZIP Heltec V4](darkmesh-web/options.png) | ![Controlli e conferme a 390 px](darkmesh-web/step3mobile.png) |

1. Avviare la radio senza tenere premuto BOOT. Chiudere eventuali terminali sulla stessa porta. Se compare **Seleziona porta USB**, autorizzare la radio. Poi usare **Rileva via USB** e scegliere la porta se richiesto. Il primo riquadro mostra VID e PID se disponibili, il tentativo in corso e l’esito.
2. Se la radio risponde, controllare il target. OLED (`heltec-v4`) e TFT (`heltec-v4-tft`) condividono l’ID 110. In assenza di target occorre scegliere la variante. Se manca una risposta, **Leggi chip ESP** interroga la ROM e riavvia la scheda senza scrivere. Il risultato ESP32-S3 restringe l’elenco, ma serve ancora la scelta del modello. Se il selettore del browser è vuoto verificare cavo dati, porta e driver.
3. Per aggiornare la sola applicazione lasciare disattivato **Erase device**. Per reinstallare da zero salvare prima chiavi e configurazione, spuntare **Erase device** e premere **Prepara firmware** oppure trascinare lo ZIP originale DarkMesh riconosciuto dal catalogo. Anche dopo aver preparato il firmware si può cambiare **Erase device** al punto 3, sotto i baud. I due controlli sono sincronizzati. Il flasher riusa lo ZIP DarkMesh appena verificato. Per Meshtastic recupera le immagini dal manifest e controlla che l’applicazione sia la stessa. Il BIN applicativo isolato non basta. Controllare target e partizioni prima di digitare il nome esatto e confermare la cancellazione.
4. Nello ZIP DarkMesh `heltec-v4-2.7.26.2871161.zip` l’immagine factory include bootloader, tabella e applicazione. Si scrive a `0x0`, LittleFS a `0xc90000` come indicato dalla tabella da 16 MiB. Lo ZIP non contiene un’immagine OTA secondaria. Dopo la cancellazione la relativa partizione resta vuota.
5. **Verifica SHA-256 dopo la scrittura** è attiva per impostazione predefinita. Il browser rilegge ogni immagine dalla flash. Disattivandola si usa il checksum MD5 calcolato dall’ESP32 per ciascuna immagine. La modalità rapida evita di trasferire di nuovo il firmware via USB. I controlli dei file in ingresso rimangono invariati.
6. Durante la scrittura il terminale riceve i messaggi di esptool. A scrittura completata il flasher rilascia BOOT e invia un impulso RTS. Anche un timeout della verifica richiede il riavvio e genera un avviso di verifica incompleta. Una scrittura interrotta o un checksum discordante bloccano invece l’avvio automatico. Dopo il reset la porta viene rilasciata e riaperta a 115200 baud se l’opzione è attiva. **Stop** libera la porta. Se il dispositivo si ripresenta con un’altra porta, usare **Apri porta** e verificare la versione avviata. [Implementazione di riferimento Meshtastic](https://github.com/meshtastic/web-flasher/blob/c6e0b6df23cbfed46dd8a8633aa5ef82a42f9cc7/stores/firmwareStore.ts#L1017-L1052).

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
| Rilevamento USB | Fino a quattro richieste in 10 secondi, lettura dei pacchetti frammentati, target PlatformIO, modello e versione. Ricontrollo della radio prima di DFU e flash sulla porta rilevata | Il rilevamento del modello richiede il protocollo DarkMesh o Meshtastic. Per gli ESP è disponibile anche la lettura del chip. Le varianti ambigue richiedono scelta manuale. Gli ID 33 e 128 da soli non autorizzano la selezione automatica |
| Unità UF2 | Lettura di `INFO_UF2.TXT`, Board-ID, versione e SoftDevice quando presenti. Ricontrollo prima della copia | Alcuni volumi condividono l'ID. Confermare sempre la variante. Se il browser non offre la scelta della cartella, scaricare il file e copiarlo manualmente |
| nRF52840 | DFU su richiesta dopo il rilevamento seriale, oppure doppio RESET. Copia diretta o download UF2 | Se il volume scompare durante la scrittura o la chiusura, verificare la versione dopo il riavvio |
| Manutenzione UF2 | Download separato delle immagini erase e bootloader disponibili nel manifest, con confronto SHA-256 | Nessuna applicazione automatica delle immagini di manutenzione |
| ESP32, S2, S3, C3 e C6 | Scelta baud, aggiornamento con controllo chip e partizione, avanzamento, SHA-256 tramite rilettura oppure MD5 sul chip, reset automatico | La sola corrispondenza del chip non identifica la revisione della scheda |
| Installazione completa ESP32 | Erase device con ZIP DarkMesh verificato (factory e LittleFS) oppure manifest Meshtastic (factory, OTA e filesystem). Richiede conferma e digitazione del target | Cancella configurazione e chiavi. Per DarkMesh la partizione OTA secondaria resta vuota |
| Monitor seriale | Registro esptool in tempo reale, riapertura opzionale a 115200 baud dopo il reset, stop, pulizia e salvataggio degli ultimi 65.536 caratteri | Durante il flash la porta è riservata a esptool. Su UF2 aprire il monitor manualmente al riavvio |
| Altri strumenti | Collegamento al flasher ufficiale con il target selezionato | Provisioning BLE, Fastboot e Rockchip restano esterni |

Riferimenti tecnici [DarkMesh Firmware 2.7.26-darkmesh](https://github.com/emp3r0r7/DarkMesh-Firmware/tree/2871161) e [Meshtastic Web Flasher](https://github.com/meshtastic/web-flasher/tree/c6e0b6d). Le illustrazioni [XIAO](https://github.com/meshtastic/web-flasher/blob/c6e0b6d/public/img/devices/seeed_xiao_nrf52_kit.svg) e [T096](https://github.com/meshtastic/web-flasher/blob/c6e0b6d/public/img/devices/heltec-t096.svg) sono escluse dalla GPL del codice secondo la [nota sugli SVG di Meshtastic](https://github.com/meshtastic/web-flasher/blob/c6e0b6d/public/img/devices/README.md). Verificare l’autorizzazione prima del merge.

## Verifiche prima del merge

| Prova | Esito |
| --- | --- |
| Workspace | 625 test superati in 79 file. Lint, formato, TypeScript web e build PWA superati |
| Discovery simulato | LONG_FAST, MEDIUM_FAST, MEDIUM_SLOW, SHORT_FAST da 120 secondi e ripristino. Riprodotti anche quattro ascolti da 300 secondi con cinque errori di portata a ogni cambio, riselezione in pausa e blocco GATT finale. Test separato per il successo automatico al terzo tentativo. Verificati quattro ascolti a caldo, ripristino TX con una ripetizione mirata, assenza delle due API di ricerca e due aperture bloccate ai passi 2 e 4 e al ripristino, senza selettore né clic. Simulata la riselezione durante un’apertura GATT bloccata al secondo preset, con annullamento, salvataggio, rifiuto della radio errata, ripresa dal secondo preset e verifica TX. Simulati due riagganci riusciti e quattro aperture GATT bloccate su MEDIUM_SLOW. Verificati ripresa diretta, annullamento, scadenza del selettore, risposta tardiva ignorata, ripresa manuale e verifica TX senza riscrivere il preset. Lettura dei messaggi Protobuf con errori ai passaggi 1→2 e 3→4. Verificati dispositivo Bluetooth obsoleto, errore di portata senza elenco dispositivi, ricerca bloccata, configurazione lenta, assente o incompleta, riaggancio manuale e arresto dei tentativi per altri 402 secondi dopo il timeout. Simulati annuncio prematuro, scelta Bluetooth oltre il timeout, pausa durante il cambio e il ripristino, riavvio di 24,5 secondi, annuncio BLE ritardato, errore di portata persistente, mancato riaggancio al ripristino con TX ON oppure OFF, scadenza del recupero, profilo diverso, TX disattivata alla seconda lettura, mancata risposta, ID risposta errato, profilo iniziale TX OFF e lettura senza notifiche. Da verificare sulla radio fisica |
| Chromium | Home verificata a 320, 360, 375, 390, 430, 640, 768, 1024 e 1280 px. Verificati collegamento iOS, larghezza MAPS, filtri, trascinamento BIN e ZIP, preparazione firmware, rilevamento seriale XIAO e Heltec V4, ritentativo dopo avvio lento, conferme di cancellazione, log e riapertura seriale, comando DFU e copia RAK4631 con periferiche simulate |
| Cataloghi in Chromium | Con le risposte delle API hardware e versioni salvate per la prova, verificato il passaggio da DarkMesh a Meshtastic e ritorno. Il proxy ha scaricato i manifest reali con 125 varianti per 2.7.26.54e0d8d e 157 per 2.8.3.65961e2. Per 2.7.15.567b8ea il manifest ha restituito HTTP 404 e il selettore ha mantenuto 122 modelli dal registro. Preparati i file reali per Heltec V4 (aggiornamento e installazione completa), RAK4631 e Pico senza scrivere sulle radio |
| Heltec T096 simulata | Chromium con seriale e volume UF2 simulati. Rilevamento con ID 36, richiesta DFU, controllo del volume, preparazione dei file reali DarkMesh 2.7.26.2871161 e Meshtastic 2.7.26.54e0d8d. Verificati anche la perdita del volume durante scrittura e chiusura, il caso con volume ancora leggibile, lo spazio esaurito e la copia riuscita |
| Heltec T096 fisica | Il 15 dicembre 2026 l’utente ha confermato la versione attesa sulla radio dopo il riavvio con avviso di espulsione. La prova precede la modifica del messaggio |
| Heltec V4 simulata a 921600 baud | Tre percorsi verificati in Chromium con lo ZIP reale. Installazione completa con SHA-256, installazione completa con MD5 e aggiornamento con errore simulato `No serial data received.` durante la rilettura. In tutti e tre i casi risultano il comando di reset e la riapertura del monitor. Nel terzo compare l’avviso di verifica incompleta |
| PWA in Chromium | Nella build di produzione locale un solo manifest e service worker attivo. Nelle build di preview Vercel la PWA è disattivata per evitare i reindirizzamenti alla pagina di autenticazione |
| Preview Vercel | Risposte HTTP 200 ZIP per Heltec V4, RAK4631 e XIAO nRF52840 Kit, release DarkMesh v2.7.26.2871161 |
| Controllo separato delle immagini hardware | `node scripts/check-device-images.mjs --strict` rimane rosso. Con le medesime sorgenti, mancano 87 associazioni contro 89 su main. Restano 15 differenze fra enum locali e firmware. Le 63 associazioni esistenti puntano a file presenti |
| Connessioni e canali | Con profili simulati, verificati ricerca, filtro USB, cambio vista, disconnessione senza rimozione e indirizzo precompilato. QR centrati e decodificati in Chromium a 320, 360, 390, 430 e 1280 px. URL confrontati con quelli mostrati nell’interfaccia |
| Heltec V4 fisica | Il 14 dicembre 2026 l’utente ha confermato il comportamento previsto per tutte le combinazioni delle opzioni di flash e il riavvio autonomo della scheda |
| Prove fisiche rimanenti | Connessioni BLE e USB con il nuovo menu, ripristino Discovery, nuovo avviso sulla T096, DFU e copia UF2 sulle altre schede compatibili, controllo versione e regressione delle funzioni DarkMesh. Build iOS nativa non eseguita |

Per il controllo immagini sono stati usati i riferimenti previsti dallo script, DarkMesh 1838541 e 2a1f319 e Meshtastic ca22ccb. Il workflow GitHub di validazione esclude le bozze. Lasciare la PR in bozza fino alla revisione.
