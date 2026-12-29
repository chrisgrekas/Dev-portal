# DAT Hellas Dev Portal

Εσωτερικό portal για τα workflows, rules, rulesets και snippets του weDAT/myClaim,
με πλήρες ιστορικό εκδόσεων και το «γιατί» κάθε αλλαγής. API-first (REST + Swagger).

**Κατάσταση:** Φάση 1 (βάση), Φάση 2 (API), Φάση 3 (frontend) και Φάση 4 (διάγραμμα workflow) έτοιμες,
με οργάνωση ανά πελάτη και wiki.

### Πλοήγηση
- Πάνω μπάρα με **δύο κύρια σημεία: Πελάτες** (`/customers`) **και Wiki**, συν ένα διακριτικό **Όλα** (`/all`) για rules / rulesets / workflows που δεν ανήκουν σε πελάτη.
- **Spotlight** με `Cmd+K` / `Ctrl+K` (ή `/`) από οποιαδήποτε σελίδα: πελάτες (7ψήφιο ή όνομα), rulesets (όνομα, περιγραφή, event, status όπου τρέχουν), rules (όνομα, περιγραφή, myClaim ID) και άρθρα wiki (βρίσκονται και από τα πεδία myClaim/weDAT μέσα τους). Κάτω από κάθε rule/ruleset φαίνεται η διαδρομή του: Πελάτης › Workflow › Status › Ruleset. Χωρίς διάκριση τόνων και κεφαλαίων· `Up` `Down` `Enter` `Esc`.
- Τα **Snippets** και το **γενικό Ιστορικό** δεν εμφανίζονται πλέον στο UI (τα endpoints μένουν στο API). Το ιστορικό ζει **ανά πελάτη**.

### Πελάτες
- **Αρχική:** μεγάλη αναζήτηση για **7ψήφιο αριθμό πελάτη** ή όνομα. 7 ψηφία + `Enter` -> σελίδα πελάτη· αν δεν υπάρχει, `+ Δημιουργία πελάτη` (editors/admins). Από κάτω, κάρτες με τους πρόσφατους πελάτες (αποθηκεύονται στον browser). Στην αρχική πάει το λογότυπο.
- **Λίστα** (`/customers`, «Πελάτες» στην πάνω μπάρα): όλοι οι πελάτες με αναζήτηση, σελίδες και `+ Νέος πελάτης` (editors/admins). Η ίδια λίστα είναι και στις Ρυθμίσεις.
- Ο **αριθμός πελάτη είναι ακριβώς 7 ψηφία** — το ελέγχουν το UI (ήπιος μετρητής `X / 7`), το API και η βάση (CHECK constraint).
- **Customer Hub** (`/customers/1234567`):
  - Header: αριθμός (κλικ = αντιγραφή), **Git repository** (`customers.git_url`, άνοιγμα σε νέο tab + αντιγραφή) ή `+ Προσθήκη Git URL`.
  - **Προϊόντα** (δίπλα στον ρόλο): pill `Προϊόντα (N) ▾` ή `+ Προϊόντα` που ανοίγει popover με αναζήτηση και checklist. Κάθε κλικ αλλάζει αμέσως τον πελάτη, χωρίς αιτιολογία, και γράφεται στο ιστορικό του («Προσθήκη/Αφαίρεση προϊόντος «SPO»»). Αν το όνομα δεν υπάρχει, το `+ Προσθήκη «…»` το δημιουργεί **για όλους** και το αναθέτει στον πελάτη. Τα ονόματα είναι μοναδικά χωρίς διάκριση πεζών/κεφαλαίων (unique index στο `lower(name)`)· αρχικά: AI Calculation, Deeplink, SPO, Youcit. Αλλάζουν editors/admins· οι υπόλοιποι βλέπουν μόνο τη λίστα. API: `GET/POST /products`, `PUT/DELETE /customers/:n/products/:productId` (idempotent), και `products` στο `GET /customers/:n`.
  - **Περιγραφή** (πρώτο tab): markdown με το τι θέλει ο πελάτης (απαιτήσεις, πλαίσιο, σημειώσεις), με την ίδια ασφαλή απόδοση όπως το wiki (χωρίς raw HTML). Editors/admins γράφουν (Γραφή / Προεπισκόπηση, δίπλα-δίπλα σε φαρδιά οθόνη) ή **εισάγουν `.md` / `.docx`** (έως 5MB): το αρχείο μετατρέπεται στον server (`POST /markdown/convert`, mammoth + turndown) και μπαίνει στον editor για έλεγχο — δεν σώζεται μόνο του. Τα `.doc` δεν υποστηρίζονται· οι εικόνες του docx παραλείπονται. Αποθήκευση μόνο με «Αποθήκευση» (`PUT /customers/:n/description`, έως 100.000 χαρακτήρες, χωρίς αιτιολογία)· στο ιστορικό γράφεται «Αλλαγή/Διαγραφή περιγραφής» με τον χρήστη. Αν κάποιος άλλος την άλλαξε στο μεταξύ, η αποθήκευση δίνει `409` και ο χρήστης διαλέγει: φόρτωση της νέας ή αντικατάσταση. Η λίστα πελατών δεν φέρνει την περιγραφή.
  - **Φίλτρο περιβάλλοντος** (`Όλα | prod | test`) που εφαρμόζεται σε όλα τα tabs.
  - Tabs **Workflows · Rules · Rulesets · Αιτήματα · Ιστορικό**. Τα rulesets προκύπτουν από τα βήματα των workflows του πελάτη (πελάτης -> workflow -> βήμα -> ruleset -> rule).
  - **Αιτήματα πελάτη:** τίτλος + ελεύθερο κείμενο· ο **συντάκτης μπαίνει αυτόματα** από τη συνεδρία (δεν τον στέλνει ο client). Κάθε αίτημα έχει **κατάσταση** `To-do` (προεπιλογή) · `In progress` · `On hold` · `Done`, που αλλάζει και κατευθείαν από την κάρτα· όταν αλλάζει **μόνο** η κατάσταση δεν χρειάζεται αιτιολογία. Στο ιστορικό η αλλαγή κατάστασης είναι δική της εγγραφή (`action`: `status todo done`) και εμφανίζεται ως «To-do → Done» με το email του χρήστη. Κατά την καταχώρηση (ή αργότερα) μπορεί να φτιαχτεί **workflow του αιτήματος**, που ζει μόνο μέσα στο αίτημα: **δεν** εμφανίζεται στα Workflows του πελάτη, στη λίστα workflows ή στο «Όλα», και σβήνεται μαζί με το αίτημα.
  - **Ιστορικό:** μόνο ό,τι αφορά τον πελάτη (τον ίδιο, τα workflows/rules του, τα rulesets των workflows του), ανά μέρα, με 24ωρη ώρα και το email του χρήστη κάτω από κάθε αλλαγή.
  - `+ Νέο workflow / rule` με τον πελάτη ήδη επιλεγμένο. Νέο ruleset: από το βήμα ενός workflow στο διάγραμμα.
- Ένας πελάτης έχει **πολλά workflows**· το καθένα έχει υποχρεωτικό **«Πότε ενεργοποιείται»** (`trigger`). Κάθε βήμα έχει **σημειώσεις**.

### Rules: Action Cards
- Κάθε έκδοση rule έχει προαιρετικό **Trigger / Condition** (π.χ. `Status = Deeplink Completed`) και **ενέργειες** με σειρά εκτέλεσης (`rule_versions.actions`, jsonb). Ο ελεύθερος κώδικας (`code`) μένει — τα παλιά rules εμφανίζονται όπως πριν.
- Layouts: **http** (μέθοδος, URL, Headers / Request / Response), **code**, **text**, **rule_ref** (Apply Rule -> άλλο rule), **status** (νέο status + συνθήκη).
- **Τύποι ενεργειών** (`action_types`): 4 προεπιλεγμένοι (Call Up URL, Save Template Fields, Apply Rule, Change Status). Όποιος γράψει νέο όνομα στο «Προσθήκη ενέργειας» (π.χ. «Send Email») τον δημιουργεί για όλη την ομάδα, διαλέγοντας layout.
- Στο Apply Rule και στα Απαιτούμενα Rules του wiki: αν το rule δεν υπάρχει, «+ Δημιουργία rule» το φτιάχνει ως placeholder χωρίς να κλείσει η φόρμα.
- Κάθε ενέργεια έχει προαιρετική **περιγραφή** (`description`). Με το «Μόνο περιγραφή» μπαίνει ενέργεια χωρίς τύπο (`typeName` κενό, `layout: text`)· ο τύπος μπορεί να επιλεγεί αργότερα. Χωρίς τύπο και χωρίς περιγραφή δεν αποθηκεύεται (400).
- **Δύο κλάδοι ενεργειών**, όπως στη μηχανή του myClaim: **PASS** (όταν καλύπτονται τα κριτήρια, πράσινο) και προαιρετικά **FAIL** (όταν ΔΕΝ καλύπτονται, κόκκινο). Ίδιοι τύποι ενεργειών και ίδιος editor στη φόρμα (↑/↓, διαγραφή, νέοι τύποι)· η αρίθμηση ξεκινά από το 1 σε κάθε κλάδο. Στην προβολή το FAIL εμφανίζεται μόνο αν υπάρχει. Στο API κάθε ενέργεια έχει `branch: 'pass' | 'fail'` (αν λείπει = `pass`, άρα οι παλιοί clients δουλεύουν ως έχουν). Στη βάση οι ενέργειες αποθηκεύονται πρώτα τα pass και μετά τα fail, με `branch` μόνο στα fail — έτσι οι παλιές (αμετάβλητες) εκδόσεις είναι ήδη pass χωρίς καμία αλλαγή δεδομένων· CHECK constraint (`0018`) δέχεται μόνο αυτές τις δύο τιμές.
- Νέα έκδοση = αλλαγή σε κώδικα **ή** trigger **ή** ενέργειες (αλλιώς 409). Το diff συγκρίνει **ανά ενέργεια**: ποιες προστέθηκαν, αφαιρέθηκαν ή άλλαξαν (π.χ. μόνο το Response της #1).
- Οι εκδόσεις μένουν αμετάβλητες (trigger στη βάση, όπως πάντα).
- **Αλυσίδα εκτέλεσης:** στη σελίδα κάθε rule, μπάρα «Καλείται από · [rule] · Καλεί», από τα Apply Rule της **νεότερης** έκδοσης κάθε rule (υπολογίζεται on-the-fly· `GET /rules/:id` -> `calls`, `calledBy`). Μετράνε και τα Apply Rule του FAIL· όσα rules συνδέονται μόνο από FAIL έχουν ένδειξη `FAIL` (`calls` / `calledBy` -> `branches`).

### Rules, workflows και rulesets από το myClaim (δοκιμαστικό)
Στον πελάτη, tab Rules ή Rulesets -> «Εισαγωγή από myClaim» (editors/admins). Ένας πελάτης τη φορά.

1. Ο σελιδοδείκτης «Εξαγωγή από myClaim» τρέχει στη σελίδα του myClaim με τη συνεδρία που είναι ήδη ανοιχτή. Μόνο διαβάζει (`ListRules`, `GetRule`, `ListRuleSets`, `GetRuleSet`, `ListCustomStatuses`, `GetStatus`, `ConditionFields`, `GetListSourceOptions`, `configResources/EMAIL_TEMPLATE`) και κατεβάζει ένα `.json`. Τρέχει στο `www.dat.de` και στο `gold.dat.de`. Δεν κάνει login και δεν διαβάζει ή κρατά token/cookie: οι κλήσεις περνούν από το jQuery της σελίδας.
2. Το αρχείο ανεβαίνει στο portal -> προεπισκόπηση -> επιλογή -> εισαγωγή (όλα μαζί ή τίποτα).

- **Περιβάλλοντα, χωριστά:** το αρχείο (v5) γράφει το `host` του· `www.dat.de` -> `prod`, `gold.dat.de` -> `test`, άγνωστο host -> 400. Αρχεία v3/v4 (χωρίς host) είναι του `prod`. Ταυτότητα είναι το ζεύγος `myclaim_env` + `myclaim_id` (rules, rulesets, workflows), οπότε μια εισαγωγή δεν αλλάζει και δεν συνδέει ποτέ κάτι του άλλου περιβάλλοντος. Το φίλτρο περιβάλλοντος στη σελίδα πελάτη χωρίζει και το ιστορικό (οι αλλαγές στον ίδιο τον πελάτη και στα αιτήματα φαίνονται σε όλα). myClaim ID γραμμένο με το χέρι στη φόρμα είναι του `prod`. Το migration `0029` έβαλε `prod` σε ό,τι είχε ήδη myClaim ID.
- Ταίριασμα με το `myclaimId` (μέσα στο ίδιο περιβάλλον): νέο rule, νέα έκδοση αν άλλαξε κάτι, τίποτα αν είναι ίδιο. Ό,τι λείπει από το αρχείο δεν σβήνεται. Οι περιγραφές ενεργειών που γράφτηκαν στο portal μένουν.
- `CallUrlStrategy` -> «Call Up URL»· `SetStatus` -> «Change Status» με το όνομα του status· κάθε άλλη ενέργεια -> κάρτα κώδικα με τις παραμέτρους της σε JSON. Η μέθοδος HTTP φαίνεται με τον κωδικό του myClaim (π.χ. `myClaim #2`). Τα υπόλοιπα στοιχεία (uuid, ενεργό, κατηγορίες, επιλογές ενεργειών) πάνε στο `rules.extra.myclaim`.
- **Rulesets** (`rulesets.myclaimId`, `rulesets.extra.myclaim`): περνούν τα πεδία της φόρμας «Set of rules» και τα rules με τη σειρά τους. Ένα ruleset δεν περνά αν λείπει κάποιο rule του. Η περιγραφή δεν αλλάζει. **Statuses:** τα ονόματα φαίνονται στη σελίδα του ruleset («Στο myClaim»). Αν ισχύει σε όλα τα workflows, συνδέεται με τα βήματα των workflows του πελάτη που έχουν το ίδιο όνομα (χωρίς τόνους/πεζά/κεφαλαία). Συνδέσεις που έγιναν με το χέρι μένουν· βγαίνει μόνο ό,τι αφαιρέθηκε στο myClaim. Τα έτοιμα statuses του myClaim (π.χ. «Έκλεισε») δεν είναι στη λίστα και φαίνονται με τον αριθμό τους. Τιμές χωρίς γνωστή ετικέτα μένουν όπως τις γράφει το myClaim (`LABELS` στο `myclaim-map.ts`).
- **Workflows** (`workflows.myclaimId`, `workflow_steps.myclaimId`): χτίζονται από τα `parents` / `children` κάθε status (`GetStatus`), που λένε ανά workflow από πού έρχεται και πού πάει, με ρόλους (`INSURANCE` -> Ασφαλιστική, `EXPERT` -> Πραγματογνώμονας, `REPAIRER` -> Συνεργείο, οι άλλοι όπως είναι). Τα ονόματα των workflows έρχονται από τη λίστα «Επεξεργασία τρέχοντος workflow» της σελίδας ενός status: πρέπει να έχει ανοίξει πριν τον σελιδοδείκτη, αλλιώς «myClaim workflow 5521». Στην προεπισκόπηση κάθε workflow πάει σε νέο ή σε υπάρχον workflow του πελάτη· μετά την πρώτη εισαγωγή πάει πάντα στο ίδιο. Τα statuses ταιριάζουν με τον αριθμό, αλλιώς με το όνομα, και κρατούν θέση, χρώμα, σημειώσεις. Τίποτα δεν σβήνεται. Τα rulesets συνδέονται με τα βήματα με τον αριθμό του status (και με το όνομα όσα βήματα δεν έχουν αριθμό).
- Αν αλλάξει ο κώδικας του σελιδοδείκτη, πρέπει να τον ξανασύρει κάθε χρήστης.
- **Κωδικοί και κλειδιά περνούν όπως είναι** (εσωτερική χρήση): τα βλέπει κάθε χρήστης του portal, και οι εκδόσεις δεν σβήνονται. Το `.json` της εξαγωγής τα περιέχει κι αυτό: σβήσ' το μετά την εισαγωγή.
- **Μεταφορά παραγωγή <-> gold** (σελιδοδείκτης «Μεταφορά myClaim», `apps/web/src/lib/myclaimTransfer.ts`): γράφει στο myClaim όπου πατιέται (`gold.dat.de` ή `www.dat.de`) και δέχεται μόνο αρχείο εξαγωγής του άλλου. Δεν περνά από το portal.
  - Προς παραγωγή: κόκκινη κεφαλίδα, σταματά αν ο λογαριασμός είναι άλλου πελάτη, και πριν γράψει ζητά τον αριθμό πελάτη.
  - Statuses, πρότυπα, πρότυπα email, workflows, λίστες και rules αντιστοιχίζονται με το όνομα (τα statuses πρώτα με το uuid), στα δίκτυα που έχουν τα rules του αρχείου (π.χ. `DATHELLAS`, `GROUPAMA`)· ό,τι δεν βρεθεί το διαλέγει ο χρήστης.
  - Ίδιο όνομα στον προορισμό: δείχνει τις διαφορές και ενημερώνει μόνο ό,τι τσεκαριστεί (μένουν id, uuid, ιδιοκτήτης και ενεργό/ανενεργό του προορισμού). Τίποτα δεν είναι τσεκαρισμένο από πριν, τίποτα δεν σβήνεται.
  - URLs, headers, παραλήπτες email και ό,τι μοιάζει με κλειδί θέλουν έγκριση ή αλλαγή, αλλιώς δεν γίνεται μεταφορά.
  - Γράφει με `SaveRule` / `SaveRuleSet`, πρώτα τα rules, και σταματά στο πρώτο λάθος. Τα νέα rulesets μένουν ανενεργά.
  - Δεν μεταφέρονται: rules με προφίλ SPO, rulesets με `processFeature`, άγνωστοι τύποι παραμέτρων. Ονόματα πεδίων και αριθμοί μέσα σε κώδικα JavaScript δεν ελέγχονται.
- Χρησιμοποιεί εσωτερικές κλήσεις του myClaim, που μπορεί να αλλάξουν χωρίς προειδοποίηση.

### Wiki (split view)
- **Μόνιμο sidebar** με live φίλτρο: **Οδηγοί**, **Γενικά & Rules** (μόνο άρθρα).
- **Άρθρο** (πλάτος ανάγνωσης ~760px): ο οδηγός σε markdown (κουμπί αντιγραφής σε κάθε code block), τα **πεδία myClaim** και **πεδία weDAT** όπως επικολλήθηκαν (`myclaim_fields`, `wedat_fields` — panel με αντιγραφή) και τα **απαιτούμενα rules** (`wiki_article_rules`). Όταν υπάρχουν τέτοια, εμφανίζεται φίλτρο `Όλα | Οδηγός | Πεδία | Rules`· οι κενές ενότητες δεν φαίνονται.
- **Τα πεδία myClaim / weDAT ζουν μόνο μέσα στο άρθρο** — δεν υπάρχει ξεχωριστός κατάλογος. Στη φόρμα του άρθρου υπάρχουν δύο monospace πλαίσια για άμεση επικόλληση. Η αναζήτηση (Spotlight και `GET /wiki/articles?search=`) ψάχνει και μέσα σε αυτά, οπότε ένα όνομα πεδίου βρίσκει τον οδηγό στον οποίο ανήκει.
- Γράφουν editors/admins· κάθε αλλαγή θέλει αιτιολογία.

### Διάγραμμα workflow
Η σελίδα κάθε workflow δείχνει διάγραμμα ροής (layout με [ELK](https://eclipse.dev/elk/), φορτώνεται μόνο σε αυτή τη σελίδα).
Το σχήμα κάθε βήματος προκύπτει αυτόματα από τις μεταβάσεις του — δεν χρειάζεται επιπλέον πεδίο στη βάση:
- χωρίς εισερχόμενες ή χωρίς εξερχόμενες μεταβάσεις -> αρχή/τέλος (οβάλ)
- 2+ εξερχόμενες -> απόφαση (ρόμβος)· οι ετικέτες των μεταβάσεων (π.χ. «Yes»/«No») εμφανίζονται στα βέλη
- αλλιώς -> βήμα (ορθογώνιο, γεμάτο χρώμα αν τρέχουν rulesets εκεί)

Η **σειρά** (`order`) των βημάτων καθορίζει ποιες μεταβάσεις είναι «επιστροφές». Μικρές ροές σχεδιάζονται οριζόντια, μεγάλες κάθετα.
Κλικ σε βήμα -> τα rulesets και rules του.

**Χρώματα:** όλοι οι ρόλοι μιας μετάβασης φαίνονται δίπλα στο βέλος, με χρώμα ανά ρόλο (`apps/web/src/lib/roles.ts` — εκεί προστίθενται νέοι, οι άγνωστοι είναι γκρι). Οι επιστροφές έχουν διακεκομμένη γκρι γραμμή. Τελικές καταστάσεις με όνομα «Ολοκληρωμένος» / «Ακυρωμένος» και παρόμοια γίνονται πράσινες / κόκκινες, εκτός αν έχει επιλεγεί άλλο χρώμα στο βήμα.

**Εισαγωγή / εξαγωγή md:** εναλλακτικά του διαγράμματος, ένα workflow φτιάχνεται (από τον πελάτη) ή ενημερώνεται (από τη σελίδα του) με πίνακα markdown — μία γραμμή ανά μετάβαση, κενή επόμενη = τελική κατάσταση:

```md
# Workflow: Ασφαλιστική – Βασικό
Trigger: Νέος φάκελος

| Κατάσταση | Επόμενη κατάσταση | Ρόλοι |
|---|---|---|
| Νέος | Σε εκτίμηση | Πραγματογνώμονας, Συνεργείο |
| Σε εκτίμηση | | |
```

Πριν αποθηκευτεί κάτι φαίνεται προεπισκόπηση. Οι καταστάσεις ταιριάζουν με το όνομα (χωρίς πεζά/κεφαλαία, τόνους, περιττά κενά) και κρατούν θέση, εμφάνιση, σημειώσεις και rulesets. Ό,τι λείπει από το αρχείο μένει, εκτός αν επιλεγεί διαγραφή. Μετονομασία κατάστασης: πρώτα στο portal, αλλιώς φαίνεται ως νέα. Οι **ρόλοι** (`workflow_transitions.roles`) είναι ρόλοι του myClaim, όχι των χρηστών του portal· αλλάζουν και από το UI (κλικ στην επόμενη κατάσταση, στην κάρτα του βήματος). Ετικέτες μεταβάσεων και σημειώσεις δεν υπάρχουν στο md.

**Εξαγωγή PNG:** κουμπί δίπλα στο «Εξαγωγή md» (στην προβολή «Διάγραμμα»), για όλους τους χρήστες. Κατεβάζει ολόκληρο το διάγραμμα με τη διάταξη της οθόνης (rulesets μόνο αν εμφανίζονται), σε διπλή ανάλυση και πάντα με το ανοιχτό θέμα. Η εικόνα φτιάχνεται στον browser (`html-to-image`, φορτώνει με το πάτημα).

**Μετακίνηση βημάτων (editors/admins):** σύρε ένα βήμα με το ποντίκι· τα βέλη ακολουθούν και οι θέσεις όλων των βημάτων αποθηκεύονται (`workflow_steps.pos_x/pos_y`), ώστε η διάταξη να μένει ίδια για όλους. Το «Αυτόματη διάταξη» (δίπλα στο zoom) επαναφέρει τη διάταξη του ELK. Οι θέσεις είναι μόνο εμφάνιση: δεν θέλουν αιτιολογία και δεν γράφονται στο ιστορικό. Βήμα που προστίθεται αργότερα μπαίνει στη θέση του ELK μέχρι να το μετακινήσεις.

**Νέα μετάβαση με σύρσιμο (editors/admins):** περνώντας το ποντίκι πάνω από ένα βήμα εμφανίζονται τελείες στις 4 πλευρές του. Σύρε από μια τελεία πάνω σε άλλο βήμα και η μετάβαση δημιουργείται (χωρίς ετικέτα). Επιτρέπεται και μετάβαση στον εαυτό του (σύρε έξω από το βήμα και ξανά πάνω του· σχεδιάζεται ως θηλιά δεξιά). Διπλή μετάβαση δεν επιτρέπεται (`409` και από το API).

**Δεξί κλικ σε βήμα (editors/admins):** μενού με *Rules του βήματος*, *Επεξεργασία* και *Διαγραφή*. Η διαγραφή σβήνει και τις μεταβάσεις του βήματος· τα rulesets μένουν (απλώς αποσυνδέονται).

**Σχήμα και χρώμα:** στη φόρμα του βήματος διαλέγεις σχήμα (*Αυτόματο* · Αρχή/τέλος · Βήμα · Απόφαση) και χρώμα (προεπιλογή, πράσινο, πορτοκαλί, κόκκινο, μωβ, γκρι — με παραλλαγές για dark mode). Όπως και οι θέσεις, είναι μόνο εμφάνιση: δεν θέλουν αιτιολογία ούτε γράφονται στο ιστορικό. Αιτιολογία ζητείται μόνο όταν αλλάζει όνομα, σειρά ή σημειώσεις.

## Stack
- **Web:** React + Vite + TypeScript, TanStack Query, React Router 7. Minimal design με Apple αισθητική, light/dark αυτόματα
- **API:** NestJS 11 (Express 5) + TypeScript
- **Βάση:** PostgreSQL + Drizzle ORM (καθαρή TypeScript, migrations ως αρχεία SQL στο `apps/api/drizzle/`)
- **Auth:** JWT για χρήστες, `X-API-Key` για συστήματα
- Χωρίς Docker

## Εγκατάσταση

### 1. Προαπαιτούμενα
- **Node.js 20+** (LTS) — https://nodejs.org
- **PostgreSQL 14+**
  - Windows: installer από https://www.postgresql.org/download/windows/ (κράτα τον κωδικό του χρήστη `postgres`· πρόσθεσε το `C:\Program Files\PostgreSQL\<έκδοση>\bin` στο PATH για το `psql`/`pg_dump`)
  - Ubuntu/Debian: `sudo apt install postgresql`

### 2. Βάσεις δεδομένων
Άνοιξε `psql` ως `postgres` (Windows: «SQL Shell (psql)» · Linux: `sudo -u postgres psql`) και τρέξε:
```sql
CREATE USER portal WITH PASSWORD 'portal';
CREATE DATABASE devportal OWNER portal;
CREATE DATABASE devportal_test OWNER portal;
```

### 3. Ρυθμίσεις
```bash
cd apps/api
cp .env.example .env        # Windows PowerShell: copy .env.example .env
```
Άλλαξε το `JWT_SECRET` σε μια μεγάλη τυχαία τιμή.

### 4. Εγκατάσταση, migrations, δεδομένα δοκιμής
Από τον ριζικό φάκελο:
```bash
npm install
npm run db:migrate
npm run db:seed      # ΨΕΥΤΙΚΑ δεδομένα — σβήνει ό,τι υπάρχει στη βάση!
```

### 5. Εκκίνηση
```bash
npm run api
```
- API: http://localhost:3000/api/v1
- **Swagger:** http://localhost:3000/api/docs -> τρέξε `POST /auth/login` (το session cookie μπαίνει αυτόματα) ή *Authorize* με `X-API-Key`
- Login δοκιμής: `admin@example.com` / `admin123` — **μόνο για τοπική χρήση**, άλλαξέ το πριν ανέβει σε server

Σε δεύτερο τερματικό:
```bash
npm run web
```
- **Portal:** http://localhost:5173 (το `/api` προωθείται αυτόματα στο API, οπότε δεν χρειάζεται ρύθμιση CORS)
- Για production: `npm run build:web` -> στατικά αρχεία στο `apps/web/dist/`. Αν το API είναι σε άλλο domain, όρισε `VITE_API_URL` πριν το build (βλ. `apps/web/.env.example`) και `CORS_ORIGIN` στο API.

## Χρήσιμες εντολές
| Εντολή | Τι κάνει |
|---|---|
| `npm run api` | Ξεκινάει το API με auto-reload |
| `npm run web` | Ξεκινάει το portal (Vite dev server) |
| `npm run build:web` | Typecheck + production build του portal |
| `npm test` | Τρέχει τα tests (στη βάση `devportal_test`) |
| `.forgejo/workflows/ci.yml` | Σε κάθε push στο `main` και σε κάθε pull request στο `git.wedat.gr`: έλεγχος τύπων, build και όλα τα tests σε προσωρινή βάση. Χρειάζεται runner με Docker και ετικέτα `docker` |
| `npm run backup` | `pg_dump` σε `apps/api/backups/` |
| `npm run db:migrate` | Εφαρμόζει νέα migrations |
| `npm run db:generate -w apps/api` | Δημιουργεί migration αφού αλλάξεις το `src/db/schema.ts` |

## Βασικοί κανόνες του σχεδιασμού
- **Οι εκδόσεις κώδικα είναι αμετάβλητες.** Κάθε αλλαγή = `POST /rules/:id/versions` με `code` + `reason`.
  Η βάση έχει trigger που μπλοκάρει UPDATE/DELETE στο `rule_versions` — ακόμα κι αν κάποιος γράψει SQL με το χέρι.
- **Κάθε αλλαγή γράφει αυτόματα στο ιστορικό** (`/changelog`) με author και reason, στην ίδια transaction.
- **Το `reason` είναι υποχρεωτικό** σε κάθε αλλαγή.
- **Κανένα endpoint χωρίς auth**, εκτός από login / logout.
- Ρόλοι: `viewer` (μόνο ανάγνωση), `editor` (και εγγραφή), `admin` (και χρήστες/API keys).
  Default-deny: εγγραφή σε endpoint χωρίς `@Roles` επιτρέπεται μόνο σε admin/editor.

## Ασφάλεια
| Τι | Πώς |
|---|---|
| Συνεδρία | JWT σε cookie `dp_session`: `HttpOnly` (δεν το βλέπει JavaScript -> ένα XSS δεν κλέβει το token), `SameSite=Lax`, `Secure` σε production, 12 ώρες. `POST /auth/logout` το σβήνει. Συστήματα/scripts: `X-API-Key`. |
| CSRF | `SameSite=Lax` + εγγραφές με cookie από ξένο `Origin` / `Sec-Fetch-Site: cross-site` -> 403. |
| Brute-force | Rate limit ανά IP: 100 αιτήματα/λεπτό γενικά, **5 προσπάθειες login/λεπτό** (`THROTTLE_LIMIT`, `LOGIN_THROTTLE_LIMIT`). Ο χρόνος απάντησης του login δεν μαρτυρά αν υπάρχει το email. |
| Secrets | Με `NODE_ENV=production` το API **δεν ξεκινά** αν το `JWT_SECRET` λείπει / είναι «change-me…» / < 32 χαρακτήρες, ή αν λείπει το `CORS_ORIGIN` ή είναι `*`. Κανένα endpoint δεν επιστρέφει `passwordHash` / `hashedKey`. |
| Σφάλματα | Τα μη αναμενόμενα σφάλματα (βάση κ.λπ.) γράφονται στο log του server· ο client παίρνει μόνο `500 Internal server error`. |
| Log αιτημάτων | `apps/api/logs/access-YYYY-MM-DD.log`, μία γραμμή ανά αίτημα: ώρα, μέθοδος, path, status, διάρκεια, χρήστης. Ποτέ query, body, headers, cookies ή κωδικοί. Τα παλιά σβήνονται μετά από 14 ημέρες (`LOG_DIR`, `LOG_DAYS`). |
| Logins & χρήστες | Συνδέσεις, αποτυχημένες προσπάθειες, νέοι χρήστες, αλλαγές ρόλου και API keys γράφονται στο ιστορικό (`/changelog?entityType=User` ή `ApiKey`). Τα βλέπει μόνο ο admin. |
| XSS | Markdown: το raw HTML εμφανίζεται ως κείμενο + DOMPurify με αυστηρή λίστα (χωρίς script/iframe/form/style, links μόνο http(s)/mailto). `gitUrl`: μόνο `http(s)://` (API + frontend). |
| Injection | Όλα τα queries μέσω Drizzle με παραμέτρους (κανένα `sql.raw`). |
| Μεγέθη | Σώμα αιτήματος έως 1 MB (413)· κάθε πεδίο κειμένου έχει `MaxLength` (`src/common/limits.ts`). |
| Headers | `helmet`: CSP, `X-Content-Type-Options`, `X-Frame-Options`, HSTS (production)· χωρίς `X-Powered-By`. |
| Swagger | Κλειστό σε production (εκτός αν `ENABLE_SWAGGER=true`). |
| Frontend build | Χωρίς source maps· CSP `<meta>` στο `index.html`· μόνο το δημόσιο `VITE_API_URL` μπαίνει στο bundle. |
| Εξαρτήσεις | NestJS 11 (Express 5), React Router 7 — `npm audit`: 0 ευπάθειες. Τρέχε `npm audit --omit=dev` πριν από κάθε ανέβασμα. |

### Ανέβασμα σε server — checklist
1. `apps/api/.env`: `NODE_ENV=production`, νέο `JWT_SECRET` (`node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`), `CORS_ORIGIN=https://<portal>`, `TRUST_PROXY=1` αν υπάρχει reverse proxy, κωδικός βάσης ≠ `portal`.
2. Άλλαξε τον κωδικό του `admin@example.com` (ή φτιάξε νέο admin και σβήσε τον δοκιμαστικό). **Μην τρέξεις `db:seed` στον server.**
3. Σέρβιρε το portal και το API από το **ίδιο origin** μέσω HTTPS (π.χ. nginx: `/` -> `apps/web/dist`, `/api` -> `localhost:3000`). Έτσι το cookie μένει first-party.
4. Ο web server να στέλνει και ως headers: `Content-Security-Policy` (ίδιο με το `<meta>` + `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Strict-Transport-Security`.
- `myclaimId` + `source` (manual/sync) υπάρχουν ήδη για τον μελλοντικό συγχρονισμό με το myClaim.

## Βασικά endpoints
- `POST /auth/login` -> βάζει το HttpOnly session cookie (το body έχει μόνο τον χρήστη) · `POST /auth/logout` · `GET /auth/me`
- `GET /customers/:customerNumber` -> ο πελάτης με workflows, rules, rulesets (μέσω workflows) και snippets
- `GET /customers?search=` -> αναζήτηση (ο αριθμός ταιριάζει από την αρχή, το όνομα οπουδήποτε)
- `PATCH /customers/:customerNumber` -> όνομα / αριθμός / `gitUrl` (με `reason`)
- `GET /customers/:customerNumber/history?environmentId=&page=` -> ιστορικό μόνο για τον πελάτη (με `entityName`)
- `GET /search?q=&customer=` -> Spotlight: πελάτες, rulesets και rules με `path` και `morePaths` (προηγείται η διαδρομή του `customer`), άρθρα (ψάχνει σε τίτλο, κείμενο και πεδία myClaim/weDAT)
- `GET /wiki/summary` -> τίτλοι άρθρων + πρόσφατες αλλαγές (sidebar)
- `?withoutCustomer=true` στα `/rules`, `/rulesets`, `/workflows` -> μόνο όσα δεν ανήκουν σε πελάτη
- `PATCH /workflows/:id/steps/:stepId` -> όνομα, σειρά, σημειώσεις βήματος (με `reason`)
- `GET /wiki/articles?search=&category=guide|general|rules`, `GET|POST|PATCH|DELETE /wiki/articles/:id` (με `myclaimFields`, `wedatFields`, `ruleIds` — κενό κείμενο -> αφαιρείται· το `search` ψάχνει σε `title`, `body`, `myclaimFields`, `wedatFields`)
- `GET /rules?search=&customerId=&environmentId=&page=&pageSize=`
- `GET /rules/:id` -> με την τρέχουσα έκδοση κώδικα, πελάτες, περιβάλλοντα, rulesets
- `POST /rules/:id/versions` -> **νέα έκδοση (η κύρια ενέργεια)**: `code`, `triggerCondition`, `actions[]`, `reason`
- `POST /rules/:id/archive` · `POST /rulesets/:id/archive` (`reason`) -> «διαγραφή» = αρχειοθέτηση: κρύβεται από λίστες, αναζήτηση, πελάτες, rulesets και workflows· εκδόσεις, συνδέσεις και ιστορικό μένουν · `POST …/restore` (`reason`) -> επαναφορά όπως ήταν · `?archived=true` στις λίστες -> μόνο τα αρχειοθετημένα · η εισαγωγή myClaim επαναφέρει ό,τι ξαναέρχεται
- `POST /rules/myclaim-import/preview` (multipart: `file`, `customerNumber`) -> τι θα άλλαζε · `POST /rules/myclaim-import` (+ `token`, `selected` / `selectedRulesets` / `selectedWorkflows` = myClaim ids με κόμμα, `workflowTargets` = `5521:12,100:new`, `reason`) -> `{ created, updated }`· `409` αν άλλαξε κάτι μετά την προεπισκόπηση
- `GET /action-types?search=`, `POST /action-types` (`{ name, layout }`, editors/admins)
- `GET /rules/:id/versions`, `GET /rules/:id/versions/:n`
- `GET /workflows/:id/graph` -> βήματα, μεταβάσεις και rulesets/rules ανά βήμα (για τον γράφο)
- `POST /workflows/:id/steps`, `POST /workflows/:id/transitions`
- `PATCH /workflows/:id/transitions/:transitionId` -> ρόλοι μετάβασης (`roles`, `reason`)
- `POST /workflows/import/preview` (`markdown`, προαιρετικά `workflowId`) -> τι θα άλλαζε, χωρίς αποθήκευση · `POST /workflows/import` (+ `reason`, `deleteMissing`, `customerIds` για νέο, `token` της προεπισκόπησης για ενημέρωση· `409` αν το workflow άλλαξε στο μεταξύ) · `GET /workflows/:id/markdown` -> εξαγωγή
- `DELETE /workflows/:id` (`reason`) -> διαγραφή workflow μαζί με βήματα και μεταβάσεις· τα rulesets/rules μένουν, το ιστορικό μένει· όχι για workflow αιτήματος (`400`, σβήνεται με το αίτημα)
- `DELETE /workflows/:id/steps/:stepId` -> διαγραφή βήματος · `shape` (`terminal|process|decision|null`) και `color` (`blue|green|orange|red|purple|gray|null`) στο `POST`/`PATCH` βήματος, χωρίς `reason`
- `PUT /workflows/:id/layout` (`{ positions: [{ stepId, x, y }] }`) · `DELETE /workflows/:id/layout` -> θέσεις βημάτων στο διάγραμμα (το `GET /workflows/:id/graph` δίνει `x`, `y` ή `null`)
- `GET|POST /customers/:customerNumber/requests` (POST: `title`, `body`, προαιρετικά `status`, `workflowName`) · `status`: `todo|in_progress|on_hold|done`· `PATCH` μόνο με `status` δεν θέλει `reason` · `PATCH|DELETE /customer-requests/:id` · `POST /customer-requests/:id/workflow`
- `/rulesets`, `/snippets`, `/customers`, `/environments`, `/changelog`
- `POST /api-keys` (admin) -> το key εμφανίζεται **μία φορά**

## Επόμενα βήματα
1. Επεξεργασία μεταβάσεων μέσα από το διάγραμμα (ετικέτα, διαγραφή — θέλει και endpoints στο API)
2. Αργότερα: script συγχρονισμού με το myClaim, που καλεί αυτό το API με API key
