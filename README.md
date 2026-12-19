# Note Editor

Et værktøj til at skrive notater ud fra tekst på websider. Appen kører i
browseren på https://kattefar.github.io/note-editor-app/, og udvidelsen i mappen `extension/` henter tekst og
felter fra de sider, du arbejder på.

Dine noter gemmes kun i din egen browser. Intet sendes nogen steder hen.

## Sæt det op (Chrome)

1. Hent filerne: tryk på den grønne knap **Code** øverst på siden, og vælg
   **Download ZIP**. Pak zip-filen ud et sted, hvor den kan blive liggende.
2. Åbn `chrome://extensions`, og slå **Udviklertilstand** til (øverst til højre).
3. Klik **Indlæs upakket**, og vælg mappen `extension` i den udpakkede mappe.
4. Åbn https://kattefar.github.io/note-editor-app/

Chrome sætter kun genvejene, første gang udvidelsen indlæses. Passer de ikke,
så sæt dem på `chrome://extensions/shortcuts`.

## Brug

- **Ctrl+Mellemrum** med musen over et afsnit på en side: teksten kommer i den
  åbne note. Er der markeret tekst, kommer markeringen.
- **Ctrl+Shift+Mellemrum** over en række som "Vejkode: 0111": den bliver et
  udfyldt flettefelt.
- **Alt+Shift+N** eller udvidelsens ikon: noterne som et panel oven på siden.
- **Alt+Shift+V**: den åbne fane skrives ind i tekstfeltet under musen.
- Højreklik på en side og **Lær felterne på siden**: lær udvidelsen, hvor
  felterne står på et system, den ikke selv kan læse.

## Ny udgave

Hent zip-filen igen, og læg den nye mappe `extension` i stedet for den gamle.
Klik på den runde pil ved udvidelsen på `chrome://extensions`, og genindlæs
appen. Noterne bliver liggende.
