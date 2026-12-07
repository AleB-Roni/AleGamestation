# AleGamestation OS

Ein Linux-Betriebssystem, das direkt in **AleGamestation** startet und sich wie eine Konsole verhält.
Gebaut auf [Bazzite](https://bazzite.gg) (Fedora Atomic): Treiber für AMD, Intel und NVIDIA, Gamescope,
Steam/Proton und Controller-Unterstützung sind schon dabei. Updates kommen wie bei einer Konsole als
komplettes System-Abbild. Geht etwas schief, startest du einfach die vorige Version aus dem Boot-Menü.

## Für welche Hardware?

| Rechner | Abbild |
|---|---|
| AMD Ryzen mit integrierter Grafik (z. B. 5600G), AMD-Grafikkarten, Intel-CPUs/-Grafik | `ghcr.io/aleb-roni/alegamestation-os:stable` |
| NVIDIA-Grafikkarte | `ghcr.io/aleb-roni/alegamestation-os-nvidia:stable` |

## Installation

### Mit dem AleGamestation-OS-Installer (empfohlen)

1. Aus dem neuesten [Release](https://github.com/AleB-Roni/AleGamestation/releases/latest) herunterladen:
   - `AleGamestation-OS-Installer-<version>.iso` für AMD/Intel (z. B. Ryzen 5600G mit integrierter Grafik)
   - `AleGamestation-OS-NVIDIA-Installer-<version>.iso` für NVIDIA-Grafikkarten
2. Das ISO auf einen USB-Stick bringen: einfach auf einen **Ventoy**-Stick kopieren, oder mit
   [Fedora Media Writer](https://fedoraproject.org/workstation/download), [balenaEtcher](https://etcher.balena.io)
   bzw. [Rufus](https://rufus.ie) schreiben. Der Installer braucht den Stick nach dem Booten nicht mehr
   (lädt den Rest aus dem Internet), deshalb funktionieren alle Varianten.
3. Den Rechner per **LAN-Kabel** ans Internet anschließen (WLAN geht im Installer auch, Kabel ist einfacher) und vom Stick starten.
4. Im Installer (Deutsch ist voreingestellt):
   - **Installationsziel:** Festplatte wählen (Achtung: Inhalte werden überschrieben, wenn du „automatisch“ wählst)
   - **Benutzer erstellen:** Name und Passwort, Haken bei „Diesen Benutzer zum Administrator machen“. Dieser Benutzer wird
     automatisch angemeldet. Legst du keinen an, erstellt der Installer `spieler` mit dem Passwort `alegamestation`
   - „Installation beginnen“. AleGamestation OS wird jetzt aus dem Internet geladen (ca. 8 GB, dauert etwas)
5. Neu starten und den Stick abziehen. Der Rechner startet direkt in AleGamestation. Beim ersten Start werden
   im Hintergrund die Emulatoren eingerichtet.

**Secure Boot:** Ist Secure Boot im BIOS an, erscheint nach der Installation einmalig ein blauer Bildschirm
„MOK management“: **Enroll MOK → Continue → Yes**, Passwort **`universalblue`**, dann **Reboot**. Alternativ
Secure Boot im BIOS ausschalten.

### USB-Stick zum Mitnehmen (wie Batocera)

Ein fertiges System, das direkt vom USB-Stick startet, ohne etwas auf dem Rechner zu installieren. Steck den
Stick an einen beliebigen PC, starte davon, spiel. Spielstände, ROMs und Einstellungen bleiben auf dem Stick.

**Du brauchst:** einen USB-3-Stick (oder eine USB-SSD) mit **mindestens 32 GB**, besser 64 GB oder mehr für ROMs.
Schnelle Sticks bzw. eine USB-SSD machen einen großen Unterschied. Alles auf dem Stick wird gelöscht.

**Am einfachsten mit dem Universal-Installer (Windows):** [`AleGamestation-Installer.exe`](https://github.com/AleB-Roni/AleGamestation/releases/download/installer/AleGamestation-Installer.exe)
(fester Link, immer der neueste Installer) starten → „USB-Stick zum Mitnehmen“ → Grafik
(AMD/Intel oder NVIDIA) und Stick wählen. Er lädt alles, prüft es, setzt die Teile zusammen und schreibt den Stick
(Windows fragt einmal nach Administratorrechten). Er kann auch die Windows-App installieren oder einen
Installations-Stick erstellen – jeweils in der neuesten oder einer älteren Version.

**Von Hand:**

1. Aus dem Release **alle Teile** herunterladen:
   - AMD/Intel: `AleGamestation-OS-USB-<version>.img.gz.part00`, `.part01`, …
   - NVIDIA: `AleGamestation-OS-NVIDIA-USB-<version>.img.gz.part00`, `.part01`, …
   - dazu `zusammenfuegen.bat` (nur Windows)
2. Die Teile zusammensetzen (GitHub erlaubt nur 2 GB pro Datei):
   - **Windows:** `zusammenfuegen.bat` in denselben Ordner legen und doppelklicken. Es entsteht `…-USB-<version>.img.gz`.
   - **Linux/macOS:** `cat AleGamestation-OS-USB-<version>.img.gz.part* > AleGamestation-OS-USB-<version>.img.gz`
3. Die `.img.gz` mit [Rufus](https://rufus.ie) oder [balenaEtcher](https://etcher.balena.io) auf den Stick schreiben
   (nicht entpacken, beide Programme können `.img.gz` direkt). **Ventoy geht hier nicht**, Ventoy startet nur ISOs.
4. Am Ziel-PC vom Stick starten (Boot-Menü meist mit **F12**, **F11**, **F8** oder **Esc**). **Secure Boot im BIOS ausschalten**.
5. Beim ersten Start vergrößert sich das System auf den ganzen Stick, stellt Deutsch ein und meldet den Benutzer
   **`spieler`** (Passwort **`alegamestation`**) automatisch an. Danach richtet es wie gewohnt die Emulatoren ein
   (Internet nötig, dauert beim ersten Mal etwas).

**USB-Modus (automatisch):** Läuft das System von einem USB-Laufwerk, schaltet es bei jedem Start einen schonenden
Modus ein: Protokolle und Browser-Cache nur im Arbeitsspeicher, komprimiertes und selteneres Schreiben auf den Stick,
keine Dateisuche im Hintergrund, und häufig gebrauchte Programmteile (App, Oberfläche, Grafiktreiber, Schriften) werden
nach dem Start einmal am Stück in den Arbeitsspeicher geladen. Das Einrichten der Emulatoren läuft mit niedrigster
Priorität. Am meisten bringt trotzdem schnelle Hardware: USB-3-Anschluss und ein schneller Stick oder eine kleine USB-SSD.

Der Stick bekommt die gleichen System-Updates wie eine installierte Version (☰-Menü → „System aktualisieren“).
Welches Abbild? Das normale läuft auf fast allem (AMD, Intel, auch Laptops). Das NVIDIA-Abbild nur für Rechner mit
NVIDIA-Grafikkarte.

### Alternativ: bestehendes Bazzite umstellen

Bazzite (Deck-Edition) von [bazzite.gg](https://bazzite.gg) installieren, im Desktop ein Terminal öffnen und
```bash
sudo bootc switch ghcr.io/aleb-roni/alegamestation-os:stable
```
(NVIDIA: `alegamestation-os-nvidia:stable`) ausführen, dann neu starten.

> Hinweis: Installer und Updates laden das System aus der GitHub Container Registry. Die Pakete
> `alegamestation-os` und `alegamestation-os-nvidia` müssen dafür auf GitHub **öffentlich** sein
> (Profil → Packages → Paket → Package settings → Change visibility → Public).

## Bedienung

- **Konsolen-Oberfläche** (Standard): Der KDE-Desktop läuft immer, AleGamestation startet darauf im Vollbild. Spiele, Emulatoren und Dateidialoge sind normale Fenster – das ganze System bleibt bedienbar.
- **Gamescope-Spielmodus** (optional, ohne Desktop im Hintergrund): `alegamestation-session gamescope`.
- **Zum Desktop:** ☰-Menü → „Zum Desktop“ oder **Strg+Alt+D** – AleGamestation wird nur minimiert (sofort).
- **Zurück:** PS-/Xbox-Taste, Desktop-Symbol „Zurück zu AleGamestation“ oder Klick in der Taskleiste.
- **Fenster schließen:** im Overlay „Fenster schließen“ (schließt das aktive Programm, z.B. einen hängenden Emulator).
- **Freigaben (SMB):** Einstellungen → Verbindungen → Freigaben: Passwort festlegen, dann am Windows-PC `\\<IP>\ROMs` bzw. `\\<IP>\Freigabe` öffnen. Werden bei jedem Start automatisch eingerichtet.
- **Zurück zu AleGamestation:** Desktop-Symbol „Zurück zu AleGamestation“ (auch im Startmenü unter Spiele).
- **Alles auf einmal aktualisieren:** Desktop-Symbol **„AleGamestation aktualisieren“** (auch im Startmenü) – bringt App, System
  (das gleiche Abbild wie auf dem USB-Stick) und Emulatoren auf den neuesten Stand und fragt am Ende nach dem Neustart.
- **App-Updates:** Die App aktualisiert sich selbst (beim Start und alle 6 Stunden, wie unter Windows) – ohne System-Update
  und ohne Neuinstallation. Sie liegt dann unter `~/.local/share/alegamestation/app/`; gestartet wird immer die neuere von
  beiden (Update oder die im System mitgelieferte).
- **System aktualisieren:** AleGamestation sucht beim Start und alle 6 Stunden selbst nach Updates und fragt, ob gleich aktualisiert werden soll (abschaltbar: Einstellungen → System → Allgemein). Manuell: ☰-Menü → „System aktualisieren“. Das lädt das neueste Abbild samt neuester App.
  Aktiv wird es nach dem Neustart. Neue App-Versionen landen automatisch im Abbild, sobald ein Release
  erstellt wird.
- **Emulatoren ergänzen/reparieren:** ☰-Menü → „Emulatoren einrichten / ergänzen“.
- **Emulatoren laden & aktualisieren:** ☰-Menü → „Emulatoren laden & aktualisieren“ (oder Einstellungen → Emulatoren → Laden & Updates):
  Eden (Switch), RetroArch, Dolphin, DuckStation, PCSX2, PPSSPP, melonDS, Cemu, Azahar, RPCS3 per Knopfdruck, eigene
  GitHub-/Forgejo-Quellen, tägliche automatische Updates.
- **Fernzugriff (Tailscale):** Einstellungen → Fernzugriff → „Verbinden“ → QR-Code mit dem Handy scannen. Danach ist der
  Rechner in deinem Tailnet erreichbar, und RomM kann über seine Tailscale-Adresse auch unterwegs genutzt werden.
- **ROMs:** in `~/ROMs/<konsole>` kopieren, z. B. über den Desktop, per Netzwerkfreigabe oder über RomM.

**Ohne passende Grafik** (z. B. in Hyper-V oder einer VM ohne 3D-Beschleunigung) kann der Gamescope-Spielmodus
nicht laufen. AleGamestation OS erkennt das und startet dann den Desktop mit AleGamestation als normalem Fenster
statt eines schwarzen Bildschirms. In Hyper-V vor der Installation **Secure Boot ausschalten**
(VM-Einstellungen → Sicherheit), mindestens 8 GB RAM und 64 GB Festplatte.

## Was ist drin?

- AleGamestation (die gleiche App wie unter Windows, inkl. RomM, Home Assistant, Spotify, Bildschirmtastatur …)
- Gamescope-Sitzung `gamescope-session-alegamestation` (Spielmodus) und KDE Plasma (Desktop)
- Emulatoren als Flatpak: RetroArch (Snes9x, Mesen, mGBA, Mupen64Plus-Next, Genesis Plus GX), melonDS, Dolphin,
  DuckStation, PCSX2, PPSSPP
- Steam mit Proton (aus Bazzite) – PC-Spiele erscheinen wie unter Windows im Steam-Tab

## Aufbau (für Entwickler)

```
os/
  Containerfile                     Abbild = Bazzite-Deck + App (dist/linux-unpacked) + system_files
  system_files/
    usr/bin/alegamestation           startet die App (ALEGAMESTATION_OS=1)
    usr/bin/alegamestation-session   Wechsel Spielmodus ↔ Desktop (als Benutzer)
    usr/libexec/alegamestation-session-select   (root, per pkexec) SDDM-Autologin-Sitzung setzen
    usr/libexec/alegamestation-firstboot        Emulatoren, Cores, ROM-Ordner (pro Benutzer)
    usr/libexec/alegamestation-os-update        bootc upgrade
    usr/libexec/alegamestation-usb-setup        USB-Abbild: Partition beim ersten Start vergrößern, Deutsch einstellen
    usr/libexec/alegamestation-usb-tune/-preload USB-Modus: weniger Schreibzugriffe, häufige Dateien in den RAM laden
    usr/share/gamescope-session-plus/sessions.d/alegamestation   Gamescope-Sitzung
    usr/share/wayland-sessions/gamescope-session-alegamestation.desktop
    etc/sddm.conf.d/zz-zz-alegamestation.conf   Autologin in den Spielmodus
  installer/
    alegamestation.ks                 Kickstart: installiert das Abbild aus der Registry (ostreecontainer)
    updates/                          wird über das Installer-System gelegt: Name „AleGamestation OS“, Logo/Farben
                                      (pixmaps/alegamestation.css), ausgeblendete Schritte (conf.d), Download-Fortschritt
                                      (usr/lib/ags-anaconda)
    build-iso.sh                      Fedora-netinst-ISO + Kickstart → Installer-ISO (mkksiso)
  usb/
    zusammenfuegen.bat                setzt die Release-Teile unter Windows wieder zusammen
installer/                          Universal-Installer (Windows): Windows-App, USB-Stick, Installations-Stick, jede Version
```

Gebaut wird getrennt, damit ein App-Update nicht auf das System warten muss:
- **App-Release** („push und release“): nur Windows- und Linux-App (ca. 10 Minuten). Die Geräte aktualisieren sich selbst.
- **System-Abbild** (Workflow „OS-Abbild“): automatisch jede Woche mit der neuesten Bazzite-Basis und App, im App-Release nur
  bei Änderungen unter `os/`, oder von Hand (Actions → OS-Abbild → Run workflow).
- **Installations-ISO / USB-Abbild:** nur bei Änderungen daran, oder von Hand (Actions → USB-Stick-Abbild → Run workflow).
- **Universal-Installer:** eigener Workflow, fester Link.
