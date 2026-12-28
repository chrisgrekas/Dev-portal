// DAT Hellas Dev Portal — data model (Drizzle ORM)
// Κανόνας: το rule_versions είναι αμετάβλητο. Κάθε αλλαγή κώδικα = νέα έκδοση.
// Επιπλέον το προστατεύει trigger στη βάση (βλ. drizzle/0001_immutability.sql).
import { relations, sql } from 'drizzle-orm';
import {
  pgTable, pgEnum, serial, integer, text, timestamp, jsonb, boolean, primaryKey, uniqueIndex, index, check,
} from 'drizzle-orm/pg-core';

// τα enums γινονται κανονικοι τυποι μεσα στο postgres, δεν μπορεις να βαλεις αλλη τιμη
export const sourceEnum = pgEnum('source', ['manual', 'sync']);
// sales = βλεπει τα παντα (οπως ο viewer) και μπορει να καταχωρει νεα αιτηματα πελατων
export const roleEnum = pgEnum('role', ['admin', 'editor', 'viewer', 'sales']);

// βοηθητικες συναρτησεις για να μην γραφουμε τα ιδια timestamps σε καθε πινακα
// το $onUpdate βαζει αυτοματα την τωρινη ωρα σε καθε update (το κανει το drizzle, οχι η βαση)
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date());

// ---------- Βασικές οντότητες ----------
// Ο αριθμός πελάτη είναι ακριβώς 7 ψηφία — το επιβάλλει και η βάση.
export const CUSTOMER_NUMBER_RE = /^\d{7}$/;
// Ο ρόλος (τύπος) του πελάτη. Ένας ανά πελάτη, υποχρεωτικός. Η σειρά εδώ είναι και η σειρά στο UI.
export const CUSTOMER_TYPES = ['fleet', 'manufacturer', 'expert', 'insurance', 'bodyshop', 'other_partner'] as const;
export type CustomerType = (typeof CUSTOMER_TYPES)[number];
export const customerTypeEnum = pgEnum('customer_type', CUSTOMER_TYPES);

// ο πινακας με τους πελατες. το id ειναι εσωτερικο, ο χρηστης βλεπει μονο το customerNumber
export const customers = pgTable('customers', {
  id: serial('id').primaryKey(),
  customerNumber: text('customer_number').notNull().unique(),
  name: text('name').notNull(),
  type: customerTypeEnum('type').notNull(),
  gitUrl: text('git_url'), // repository του πελάτη (προαιρετικό)
  // Περιγραφή πελάτη σε markdown (τι θέλει, επιχειρησιακό πλαίσιο, σημειώσεις). null = δεν υπάρχει.
  description: text('description'),
  // Ποιος/πότε την άλλαξε τελευταίος. Το updatedAt χρησιμεύει και για να μην πατήσει ο ένας τις αλλαγές
  // του άλλου: ο client στέλνει ό,τι είχε φορτώσει και αν διαφέρει παίρνει 409.
  descriptionUpdatedAt: timestamp('description_updated_at', { withTimezone: true }),
  descriptionUpdatedBy: text('description_updated_by'),
  createdAt: createdAt(),
// αυτο το check ειναι μεσα στην βαση, οποτε ακομα και με SQL απο εξω δεν μπορεις να βαλεις λαθος νουμερο
}, (t) => [check('customer_number_7_digits', sql`${t.customerNumber} ~ '^[0-9]{7}$'`)]);

// Συνεργαζόμενοι αριθμοί πελάτη (Associated Customer Numbers). Ο αριθμός είναι ελεύθερος (7 ψηφία) —
// μπορεί να μην υπάρχει ακόμα πελάτης με αυτόν στο portal. Η σχέση εμφανίζεται και από τις δύο μεριές:
// αν ο A έχει τον B, ο B βλέπει τον A (βλ. CustomersController.associated).
export const customerAssociations = pgTable('customer_associations', {
  customerId: integer('customer_id').notNull().references(() => customers.id, { onDelete: 'cascade' }),
  associatedNumber: text('associated_number').notNull(),
}, (t) => [
  primaryKey({ columns: [t.customerId, t.associatedNumber] }),
  index('customer_associations_number_idx').on(t.associatedNumber),
  check('associated_number_7_digits', sql`${t.associatedNumber} ~ '^[0-9]{7}$'`),
]);

// ---------- Προϊόντα ----------
// Κοινή λίστα προϊόντων (creatable: όποιος γράψει νέο όνομα το προσθέτει για όλους).
// Το όνομα είναι μοναδικό χωρίς διάκριση πεζών/κεφαλαίων — το επιβάλλει η βάση με index στο lower(name).
export const products = pgTable('products', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('products_name_lower_unique').on(sql`lower(${t.name})`)]);
// μπαινουν απο το migration 0016 (ON CONFLICT DO NOTHING, οποτε δεν διπλασιαζονται)
export const DEFAULT_PRODUCTS = ['AI Calculation', 'Deeplink', 'SPO', 'Youcit'];

// Ποια προϊόντα έχει κάθε πελάτης. Αν σβηστεί ο πελάτης ή το προϊόν, σβήνεται και η σύνδεση.
export const customerProducts = pgTable('customer_products', {
  customerId: integer('customer_id').notNull().references(() => customers.id, { onDelete: 'cascade' }),
  productId: integer('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }),
  createdAt: createdAt(),
}, (t) => [
  primaryKey({ columns: [t.customerId, t.productId] }),
  index('customer_products_product_idx').on(t.productId),
]);

// π.χ. Production, Test, Dev
export const environments = pgTable('environments', {
  id: serial('id').primaryKey(),
  name: text('name').notNull().unique(),
});

// Από ποιο myClaim ήρθε μια εγγραφή: prod = www.dat.de, test = gold.dat.de. Το ίδιο myClaim ID μπορεί να υπάρχει
// και στα δύο για άλλο πράγμα, άρα η ταυτότητα είναι πάντα (myclaim_env, myclaim_id). Δεν αλλάζει από τις φόρμες.
// Οι ίδιες τιμές είναι και τα ονόματα στον πίνακα environments (τα εγγυάται το migration 0029).
export const MYCLAIM_ENVS = ['prod', 'test'] as const;
export type MyclaimEnv = (typeof MYCLAIM_ENVS)[number];
const myclaimEnv = () => text('myclaim_env', { enum: MYCLAIM_ENVS }).notNull().default('prod');

// ---------- Αιτήματα πελάτη ----------
// Πού βρίσκεται το αίτημα. Η σειρά εδώ είναι και η σειρά στο UI.
export const REQUEST_STATUSES = ['todo', 'in_progress', 'on_hold', 'done'] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];
export const requestStatusEnum = pgEnum('request_status', REQUEST_STATUSES);
export const customerRequests = pgTable('customer_requests', {
  id: serial('id').primaryKey(),
  // onDelete cascade = αν σβησεις τον πελατη σβηνονται και τα αιτηματα του
  customerId: integer('customer_id').notNull().references(() => customers.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  body: text('body').notNull().default(''),
  status: requestStatusEnum('status').notNull().default('todo'),
  // Ποιος το έγραψε — μπαίνει αυτόματα από τη συνεδρία (email ή apikey:όνομα), ποτέ από τον client.
  author: text('author').notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
// το index ειναι για να βρισκει γρηγορα τα αιτηματα ενος πελατη
}, (t) => [index('customer_requests_customer_idx').on(t.customerId)]);

// ---------- Workflows ----------
export const workflows = pgTable('workflows', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description'),
  // Πότε ενεργοποιείται (π.χ. «Φάκελος χωρίς deeplink»). Ένας πελάτης μπορεί να έχει πολλά workflows.
  trigger: text('trigger'),
  environmentId: integer('environment_id').references(() => environments.id),
  // εξτρα πληροφοριες σε json, δεν τις χρησιμοποιουμε ακομα αλλα τις κρατησαμε για το μελλον
  extra: jsonb('extra'),
  // Workflow που φτιάχτηκε μέσα από αίτημα πελάτη: ζει μόνο στο αίτημα και ΔΕΝ εμφανίζεται στα
  // Workflows / «Όλα». Σβήνεται μαζί με το αίτημα.
  // το unique σημαινει οτι ενα αιτημα εχει το πολυ ενα workflow
  // το workflow του myClaim από το οποίο ήρθε (όχι unique: το ίδιο, π.χ. «Προεπιλογή», το έχουν πολλοί πελάτες)
  myclaimId: text('myclaim_id'),
  myclaimEnv: myclaimEnv(),
  requestId: integer('request_id').unique().references(() => customerRequests.id, { onDelete: 'cascade' }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ενδιαμεσος πινακας (many-to-many) γιατι ενα workflow μπορει να ειναι σε πολους πελατες και αναποδα
export const workflowCustomers = pgTable('workflow_customers', {
  workflowId: integer('workflow_id').notNull().references(() => workflows.id, { onDelete: 'cascade' }),
  customerId: integer('customer_id').notNull().references(() => customers.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.workflowId, t.customerId] })]);

// Εμφάνιση βήματος στο διάγραμμα. null = αυτόματα (σχήμα από τις μεταβάσεις, χρώμα το μπλε)
export const STEP_SHAPES = ['terminal', 'process', 'decision'] as const;
export const STEP_COLORS = ['blue', 'green', 'orange', 'red', 'purple', 'gray'] as const;
export const stepShapeEnum = pgEnum('step_shape', STEP_SHAPES);
export const stepColorEnum = pgEnum('step_color', STEP_COLORS);

// τα βηματα του workflow, π.χ. 'Νεος φακελος', 'Εκτιμηση' κτλ
export const workflowSteps = pgTable('workflow_steps', {
  id: serial('id').primaryKey(),
  workflowId: integer('workflow_id').notNull().references(() => workflows.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  // η σειρα που φαινονται, μικροτερο = πιο πανω
  order: integer('order').notNull().default(0),
  // Σημειώσεις: πώς αλλάζει η κατάσταση, ποιο web service καλείται κ.λπ.
  description: text('description'),
  // Θέση στο διάγραμμα, αν τη μετακίνησε κάποιος με το ποντίκι (null = αυτόματη διάταξη)
  posX: integer('pos_x'),
  posY: integer('pos_y'),
  shape: stepShapeEnum('shape'),
  // το status του myClaim (το ίδιο status υπάρχει σε πολλά workflows)
  myclaimId: text('myclaim_id'),
  color: stepColorEnum('color'),
});

// τα βελακια του διαγραμματος. απο ποιο βημα πας σε ποιο
export const workflowTransitions = pgTable('workflow_transitions', {
  id: serial('id').primaryKey(),
  fromStepId: integer('from_step_id').notNull().references(() => workflowSteps.id, { onDelete: 'cascade' }),
  toStepId: integer('to_step_id').notNull().references(() => workflowSteps.id, { onDelete: 'cascade' }),
  label: text('label'),
  // Ρόλοι του myClaim που μπορούν να δώσουν την επόμενη κατάσταση (ελεύθερο κείμενο, [] = δεν έχει οριστεί).
  // ΔΕΝ έχουν σχέση με τους ρόλους χρηστών του portal (roleEnum).
  roles: text('roles').array().notNull().default(sql`'{}'::text[]`),
// δεν μπορεις να εχεις δυο φορες την ιδια μεταβαση απο Α σε Β
}, (t) => [uniqueIndex('transition_unique').on(t.fromStepId, t.toStepId)]);

// ---------- Rulesets & Rules ----------
// ενα ruleset ειναι μια ομαδα απο rules που τρεχουν μαζι
export const rulesets = pgTable('rulesets', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description'),
  // Πότε τρέχει, όταν δεν είναι (μόνο) αλλαγή κατάστασης — π.χ. «Εκχώρηση συνεργάτη»
  trigger: text('trigger'),
  // ---- Πεδία όπως στη φόρμα «Set of rules» του myClaim ----
  // Όλα ελεύθερο κείμενο, γραμμένα όπως στο myClaim (null = δεν έχει οριστεί):
  // Network (π.χ. «DAT Hellas»), Trigger («triggered by an event»), Moment («before the action»),
  // Valid for («me»), Rule set library («Basic»), Workflows («Apply to all workflows»),
  // Triggering roles («All available roles»)
  network: text('network'),
  triggerType: text('trigger_type'),
  moment: text('moment'),
  validFor: text('valid_for'),
  library: text('library'),
  workflows: text('workflows'),
  triggeringRoles: text('triggering_roles'),
  clearTrafficLight: boolean('clear_traffic_light').notNull().default(false),
  relevantForInvoicing: boolean('relevant_for_invoicing').notNull().default(false),
  // Το status / event (στήλη trigger) που το ενεργοποιεί τρέχει αυτόματα, χωρίς χειροκίνητη ενέργεια
  automatic: boolean('automatic').notNull().default(false),
  // «Apply the set of rules only if the order has a valid status» — φρουρός εκτέλεσης
  applyOnlyOnValidStatus: boolean('apply_only_on_valid_status').notNull().default(false),
  // null = δεν έχει οριστεί (φαίνεται σε κάθε περιβάλλον)
  environmentId: integer('environment_id').references(() => environments.id),
  myclaimId: text('myclaim_id'), // ταίριασμα στην εισαγωγή από myClaim, μαζί με το myclaimEnv
  myclaimEnv: myclaimEnv(),
  extra: jsonb('extra'), // extra.myclaim: ό,τι δεν έχει δικό του πεδίο (π.χ. ids των statuses)
  // αρχειοθετημένο = «σβησμένο»: κρύβεται παντού, αλλά μένει με τις συνδέσεις του και επανέρχεται
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex('rulesets_myclaim_unique').on(t.myclaimEnv, t.myclaimId)]);

// Πελάτες που έχουν το ruleset απευθείας (όταν δεν τρέχει σε βήμα workflow, π.χ. σε event)
export const rulesetCustomers = pgTable('ruleset_customers', {
  rulesetId: integer('ruleset_id').notNull().references(() => rulesets.id, { onDelete: 'cascade' }),
  customerId: integer('customer_id').notNull().references(() => customers.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.rulesetId, t.customerId] })]);

// Σε ποια βήματα workflow τρέχει κάθε ruleset
export const rulesetSteps = pgTable('ruleset_steps', {
  rulesetId: integer('ruleset_id').notNull().references(() => rulesets.id, { onDelete: 'cascade' }),
  stepId: integer('step_id').notNull().references(() => workflowSteps.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.rulesetId, t.stepId] })]);

// τα rules (τα ιδια δεν εχουν κωδικα, ο κωδικας ειναι στις εκδοσεις τους στο rule_versions)
export const rules = pgTable('rules', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description'),
  myclaimId: text('myclaim_id'), // ταίριασμα στην εισαγωγή από myClaim, μαζί με το myclaimEnv
  myclaimEnv: myclaimEnv(),
  source: sourceEnum('source').notNull().default('manual'),
  extra: jsonb('extra'),
  // αρχειοθετημένο = «σβησμένο»: οι εκδόσεις δεν σβήνονται ποτέ, οπότε το rule κρύβεται και επανέρχεται
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex('rules_myclaim_unique').on(t.myclaimEnv, t.myclaimId)]);

export const ruleCustomers = pgTable('rule_customers', {
  ruleId: integer('rule_id').notNull().references(() => rules.id, { onDelete: 'cascade' }),
  customerId: integer('customer_id').notNull().references(() => customers.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.ruleId, t.customerId] })]);

export const ruleEnvironments = pgTable('rule_environments', {
  ruleId: integer('rule_id').notNull().references(() => rules.id, { onDelete: 'cascade' }),
  environmentId: integer('environment_id').notNull().references(() => environments.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.ruleId, t.environmentId] })]);

export const rulesetRules = pgTable('ruleset_rules', {
  rulesetId: integer('ruleset_id').notNull().references(() => rulesets.id, { onDelete: 'cascade' }),
  ruleId: integer('rule_id').notNull().references(() => rules.id, { onDelete: 'cascade' }),
  // με ποια σειρα τρεχουν τα rules μεσα στο ruleset
  order: integer('order').notNull().default(0),
}, (t) => [primaryKey({ columns: [t.rulesetId, t.ruleId] })]);

// IMMUTABLE — ποτέ update/delete. Το rule δεν σβήνεται αν έχει εκδόσεις (restrict).
// Δομημένη ενέργεια μέσα σε μια έκδοση rule (Action Card).
export const ACTION_LAYOUTS = ['http', 'code', 'rule_ref', 'status', 'text'] as const;
export type ActionLayout = (typeof ACTION_LAYOUTS)[number];
// Δύο κλάδοι όπως στη μηχανή του myClaim: pass = όταν καλύπτονται τα κριτήρια (trigger), fail = όταν όχι.
// Αποθήκευση: πρώτα όλα τα pass, μετά όλα τα fail (σειρά εκτέλεσης μέσα σε κάθε κλάδο) και το branch γράφεται
// ΜΟΝΟ για τα fail. Έτσι οι παλιές εκδόσεις (χωρίς branch, αμετάβλητες) είναι ήδη σε αυτή τη μορφή = pass.
export const RULE_BRANCHES = ['pass', 'fail'] as const;
export type RuleBranch = (typeof RULE_BRANCHES)[number];
// πως μοιαζει καθε ενεργεια μεσα στο json του actions. ανα layout χρησιμοποιουνται αλλα πεδια
export interface RuleAction {
  id: string; // σταθερό id από τον client — για diff ανά ενέργεια
  branch?: RuleBranch; // λείπει = 'pass'
  typeName?: string; // π.χ. «Call Up URL», «Send Email»· λείπει = μόνο περιγραφή (layout text)
  layout: ActionLayout;
  description?: string; // τι κάνει η ενέργεια, με λόγια
  title?: string;
  method?: string; url?: string; headers?: string; request?: string; response?: string; // http
  content?: string; // code | text
  targetRuleId?: number; targetRuleName?: string; // rule_ref
  statusName?: string; conditionNote?: string; // status
}

// καθε φορα που αλαζει ο κωδικας ενος rule γραφεται καινουργια γραμμη εδω με version+1
export const ruleVersions = pgTable('rule_versions', {
  id: serial('id').primaryKey(),
  // restrict = ΔΕΝ σε αφηνει να σβησεις rule που εχει εκδοσεις, για να μην χαθει το ιστορικο
  ruleId: integer('rule_id').notNull().references(() => rules.id, { onDelete: 'restrict' }),
  version: integer('version').notNull(),
  // Ελεύθερος κώδικας (παλιά rules). Νέες εκδόσεις μπορεί να έχουν μόνο actions → ''.
  code: text('code').notNull().default(''),
  triggerCondition: text('trigger_condition'), // π.χ. «Status = Deeplink Completed»
  actions: jsonb('actions').$type<RuleAction[]>(), // με σειρά εκτέλεσης
  reason: text('reason').notNull(),
  author: text('author').notNull(),
  source: sourceEnum('source').notNull().default('manual'),
  createdAt: createdAt(),
// δεν γινεται να υπαρχουν δυο φορες η εκδοση 3 για το ιδιο rule
}, (t) => [
  uniqueIndex('rule_version_unique').on(t.ruleId, t.version),
  // το branch καθε ενεργειας, αν υπαρχει, ειναι 'pass' ή 'fail' (το λεει και η βαση, οχι μονο το API)
  check('rule_actions_branch_valid', sql`${t.actions} is null or not jsonb_path_exists(${t.actions}, '$[*] ? (exists(@.branch) && @.branch != "pass" && @.branch != "fail")')`),
]);

// Τύποι ενεργειών: εμπλουτίζονται από τους χρήστες (creatable).
export const actionLayoutEnum = pgEnum('action_layout', ACTION_LAYOUTS);
export const actionTypes = pgTable('action_types', {
  id: serial('id').primaryKey(),
  name: text('name').notNull().unique(),
  layout: actionLayoutEnum('layout').notNull().default('text'),
  createdAt: createdAt(),
});
// αυτοι μπαινουν απο το seed οταν στηνεις την βαση πρωτη φορα
export const DEFAULT_ACTION_TYPES: { name: string; layout: ActionLayout }[] = [
  { name: 'Call Up URL', layout: 'http' },
  { name: 'Save Template Fields', layout: 'code' },
  { name: 'Apply Rule', layout: 'rule_ref' },
  { name: 'Change Status', layout: 'status' },
];

// ---------- Snippets ----------
// κομματια κωδικα που ξαναχρησιμοποιουμε (π.χ. ενα fetch για το myClaim)
export const snippets = pgTable('snippets', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  description: text('description'),
  code: text('code').notNull(),
  language: text('language').notNull().default('javascript'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const snippetCustomers = pgTable('snippet_customers', {
  snippetId: integer('snippet_id').notNull().references(() => snippets.id, { onDelete: 'cascade' }),
  customerId: integer('customer_id').notNull().references(() => customers.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.snippetId, t.customerId] })]);

export const snippetEnvironments = pgTable('snippet_environments', {
  snippetId: integer('snippet_id').notNull().references(() => snippets.id, { onDelete: 'cascade' }),
  environmentId: integer('environment_id').notNull().references(() => environments.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.snippetId, t.environmentId] })]);

// ---------- Wiki ----------
// Άρθρα (markdown): οδηγοί (π.χ. πώς βάζεις deeplink), γενικές πληροφορίες, rules.
export const wikiCategoryEnum = pgEnum('wiki_category', ['guide', 'general', 'rules']);
export const wikiArticles = pgTable('wiki_articles', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  category: wikiCategoryEnum('category').notNull().default('guide'),
  body: text('body').notNull().default(''),
  // Πεδία όπως επικολλώνται κατευθείαν από myClaim / weDAT (ελεύθερο κείμενο).
  myclaimFields: text('myclaim_fields'),
  wedatFields: text('wedat_fields'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// Δομημένος κατάλογος πεδίων myClaim / weDAT.
export const fieldSystemEnum = pgEnum('field_system', ['myclaim', 'wedat']);
// ΣΗΜΕΙΩΣΗ: ο καταλογος πεδιων δεν φαινεται πια στο UI (τα πεδια ειναι μεσα στα αρθρα)
// τον αφησαμε στην βαση για να μην χαθουν δεδομενα
export const wikiFields = pgTable('wiki_fields', {
  id: serial('id').primaryKey(),
  system: fieldSystemEnum('system').notNull(),
  name: text('name').notNull(), // τεχνικό όνομα, π.χ. vin
  label: text('label'), // όπως φαίνεται στην οθόνη
  type: text('type'),
  description: text('description'),
  example: text('example'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex('wiki_field_unique').on(t.system, t.name)]);

// Σχετικά πεδία / rules ανά άρθρο (π.χ. ο οδηγός Deeplink δείχνει τα πεδία και τα rules που αφορά).
export const wikiArticleFields = pgTable('wiki_article_fields', {
  articleId: integer('article_id').notNull().references(() => wikiArticles.id, { onDelete: 'cascade' }),
  fieldId: integer('field_id').notNull().references(() => wikiFields.id, { onDelete: 'cascade' }),
  order: integer('order').notNull().default(0),
}, (t) => [primaryKey({ columns: [t.articleId, t.fieldId] })]);

export const wikiArticleRules = pgTable('wiki_article_rules', {
  articleId: integer('article_id').notNull().references(() => wikiArticles.id, { onDelete: 'cascade' }),
  ruleId: integer('rule_id').notNull().references(() => rules.id, { onDelete: 'cascade' }),
  order: integer('order').notNull().default(0),
}, (t) => [primaryKey({ columns: [t.articleId, t.ruleId] })]);

// ---------- Ιστορικό, χρήστες, API keys ----------
// εδω γραφεται τα παντα που αλαζουν (ποιος, ποτε, τι, γιατι). ΠΟΤΕ δεν σβηνουμε απο εδω
export const changeLog = pgTable('change_log', {
  id: serial('id').primaryKey(),
  // π.χ. 'Rule', 'Workflow', 'CustomerRequest'. ειναι text και οχι enum για να μην χρειαζεται migration καθε φορα
  entityType: text('entity_type').notNull(),
  entityId: integer('entity_id').notNull(),
  action: text('action').notNull(),
  reason: text('reason'),
  author: text('author').notNull(),
  createdAt: createdAt(),
}, (t) => [index('change_log_entity').on(t.entityType, t.entityId)]);

// οι χρηστες του portal. ο κωδικας ειναι bcrypt hash, ποτε σκετος
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: roleEnum('role').notNull().default('viewer'),
  createdAt: createdAt(),
});

// κλειδια για scripts. κραταμε μονο το sha256 hash, οχι το ιδιο το key
export const apiKeys = pgTable('api_keys', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  hashedKey: text('hashed_key').notNull().unique(),
  role: roleEnum('role').notNull().default('viewer'),
  createdAt: createdAt(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
});

// ---------- Μεταφράσεις του portal ----------
// Όσες γράφουν οι χρήστες με δεξί κλικ· υπερισχύουν όσων έχει ο κώδικας του web (apps/web/src/lib/i18n-*.ts).
export const TRANSLATION_LANGS = ['en', 'it', 'de', 'fr', 'es'] as const;
export const translations = pgTable('translations', {
  id: serial('id').primaryKey(),
  lang: text('lang', { enum: TRANSLATION_LANGS }).notNull(),
  key: text('key').notNull(), // το ελληνικό κείμενο, π.χ. «{n} βήματα»
  text: text('text').notNull(),
  author: text('author').notNull(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex('translations_unique').on(t.lang, t.key)]);

// τα relations δεν φτιαχνουν τιποτα στην βαση! ειναι μονο για να καταλαβαινει το drizzle τα with: {...}
// τα πραγματικα foreign keys ειναι τα references() πιο πανω
// ---------- Relations (για db.query.* με with:) ----------
export const workflowsRelations = relations(workflows, ({ many, one }) => ({
  steps: many(workflowSteps),
  customers: many(workflowCustomers),
  environment: one(environments, { fields: [workflows.environmentId], references: [environments.id] }),
  request: one(customerRequests, { fields: [workflows.requestId], references: [customerRequests.id] }),
}));
export const customerRequestsRelations = relations(customerRequests, ({ one }) => ({
  customer: one(customers, { fields: [customerRequests.customerId], references: [customers.id] }),
}));
export const workflowCustomersRelations = relations(workflowCustomers, ({ one }) => ({
  workflow: one(workflows, { fields: [workflowCustomers.workflowId], references: [workflows.id] }),
  customer: one(customers, { fields: [workflowCustomers.customerId], references: [customers.id] }),
}));
export const workflowStepsRelations = relations(workflowSteps, ({ one, many }) => ({
  workflow: one(workflows, { fields: [workflowSteps.workflowId], references: [workflows.id] }),
  rulesets: many(rulesetSteps),
}));
export const rulesetStepsRelations = relations(rulesetSteps, ({ one }) => ({
  ruleset: one(rulesets, { fields: [rulesetSteps.rulesetId], references: [rulesets.id] }),
  step: one(workflowSteps, { fields: [rulesetSteps.stepId], references: [workflowSteps.id] }),
}));
export const rulesetsRelations = relations(rulesets, ({ many }) => ({
  steps: many(rulesetSteps),
  rules: many(rulesetRules),
  customers: many(rulesetCustomers),
}));
export const rulesetCustomersRelations = relations(rulesetCustomers, ({ one }) => ({
  ruleset: one(rulesets, { fields: [rulesetCustomers.rulesetId], references: [rulesets.id] }),
  customer: one(customers, { fields: [rulesetCustomers.customerId], references: [customers.id] }),
}));
export const rulesetRulesRelations = relations(rulesetRules, ({ one }) => ({
  ruleset: one(rulesets, { fields: [rulesetRules.rulesetId], references: [rulesets.id] }),
  rule: one(rules, { fields: [rulesetRules.ruleId], references: [rules.id] }),
}));
export const rulesRelations = relations(rules, ({ many }) => ({
  versions: many(ruleVersions),
  customers: many(ruleCustomers),
  environments: many(ruleEnvironments),
  rulesets: many(rulesetRules),
}));
export const ruleVersionsRelations = relations(ruleVersions, ({ one }) => ({
  rule: one(rules, { fields: [ruleVersions.ruleId], references: [rules.id] }),
}));
export const ruleCustomersRelations = relations(ruleCustomers, ({ one }) => ({
  rule: one(rules, { fields: [ruleCustomers.ruleId], references: [rules.id] }),
  customer: one(customers, { fields: [ruleCustomers.customerId], references: [customers.id] }),
}));
export const ruleEnvironmentsRelations = relations(ruleEnvironments, ({ one }) => ({
  rule: one(rules, { fields: [ruleEnvironments.ruleId], references: [rules.id] }),
  environment: one(environments, { fields: [ruleEnvironments.environmentId], references: [environments.id] }),
}));
export const snippetsRelations = relations(snippets, ({ many }) => ({
  customers: many(snippetCustomers),
  environments: many(snippetEnvironments),
}));
export const snippetCustomersRelations = relations(snippetCustomers, ({ one }) => ({
  snippet: one(snippets, { fields: [snippetCustomers.snippetId], references: [snippets.id] }),
  customer: one(customers, { fields: [snippetCustomers.customerId], references: [customers.id] }),
}));
export const snippetEnvironmentsRelations = relations(snippetEnvironments, ({ one }) => ({
  snippet: one(snippets, { fields: [snippetEnvironments.snippetId], references: [snippets.id] }),
  environment: one(environments, { fields: [snippetEnvironments.environmentId], references: [environments.id] }),
}));
