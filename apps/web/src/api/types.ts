// Τύποι όπως τους επιστρέφει το NestJS API (apps/api). Ημερομηνίες έρχονται ως ISO strings.

export type Role = 'admin' | 'editor' | 'viewer' | 'sales';
export type Source = 'manual' | 'sync';

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface Principal {
  kind: 'user' | 'apikey';
  id: number;
  name: string;
  role: Role;
}

export type CustomerType = 'fleet' | 'manufacturer' | 'expert' | 'insurance' | 'bodyshop' | 'other_partner';
export interface Customer {
  id: number;
  customerNumber: string;
  name: string;
  type: CustomerType;
  gitUrl: string | null;
  createdAt: string;
}
/** Η περιγραφή (markdown) έρχεται μόνο στο GET /customers/:n, όχι στη λίστα. */
export interface CustomerDescription {
  description: string | null;
  descriptionUpdatedAt: string | null;
  descriptionUpdatedBy: string | null;
}
export type CustomerRef = Pick<Customer, 'id' | 'name' | 'customerNumber'>;

/** Προϊόν (κοινή λίστα, creatable). Ο πελάτης έχει όσα του έχουν ανατεθεί. */
export interface Product {
  id: number;
  name: string;
  createdAt?: string;
}

export interface Environment {
  id: number;
  name: string;
}

export interface RuleListItem {
  id: number;
  name: string;
  description: string | null;
  myclaimId: string | null;
  source: Source;
  updatedAt: string;
  currentVersion: number | null;
  environmentIds: number[];
  /** αρχειοθετημένο («διαγραμμένο») */
  archivedAt: string | null;
}

// ---------- Action Cards ----------
export type ActionLayout = 'http' | 'code' | 'rule_ref' | 'status' | 'text';

export interface ActionType {
  id: number;
  name: string;
  layout: ActionLayout;
  createdAt: string;
}

/** pass = όταν καλύπτονται τα κριτήρια (trigger), fail = όταν όχι */
export type RuleBranch = 'pass' | 'fail';
export interface RuleAction {
  id: string;
  /** Το API το επιστρέφει πάντα· λείπει μόνο σε ενέργειες που μόλις φτιάχτηκαν στη φόρμα (= pass). */
  branch?: RuleBranch;
  /** Λείπει = ενέργεια μόνο με περιγραφή (layout text). */
  typeName?: string;
  layout: ActionLayout;
  /** Τι κάνει η ενέργεια, με λόγια */
  description?: string;
  title?: string;
  method?: string;
  url?: string;
  headers?: string;
  request?: string;
  response?: string;
  content?: string;
  targetRuleId?: number;
  targetRuleName?: string;
  statusName?: string;
  conditionNote?: string;
}

export interface RuleVersion {
  id: number;
  ruleId: number;
  version: number;
  /** Ελεύθερος κώδικας — κενός σε εκδόσεις που έχουν μόνο actions */
  code: string;
  triggerCondition: string | null;
  actions: RuleAction[] | null;
  reason: string;
  author: string;
  source: Source;
  createdAt: string;
}

export interface Rule {
  id: number;
  name: string;
  description: string | null;
  myclaimId: string | null;
  source: Source;
  createdAt: string;
  updatedAt: string;
  /** αρχειοθετημένο («διαγραμμένο»): κρύβεται παντού, επανέρχεται */
  archivedAt: string | null;
  customers: Customer[];
  environments: Environment[];
  rulesets: { id: number; name: string }[];
  currentVersion: RuleVersion | null;
  /** Rules που καλεί αυτό (Apply Rule στη νεότερη έκδοσή του) */
  calls: RuleChainRef[];
  /** Rules που καλούν αυτό στη νεότερη έκδοσή τους */
  calledBy: RuleChainRef[];
}

export type RuleRef = { id: number; name: string };
/** Στην αλυσίδα εκτέλεσης: και από ποιον κλάδο γίνεται η κλήση (['fail'] = μόνο όταν ΔΕΝ καλύπτονται τα κριτήρια). */
export type RuleChainRef = RuleRef & { branches: RuleBranch[] };

export interface Ruleset {
  id: number;
  name: string;
  description: string | null;
  /** Πότε τρέχει, αν όχι (μόνο) σε βήμα workflow — π.χ. «Εκχώρηση συνεργάτη» */
  trigger: string | null;
  // ---- Πεδία της φόρμας «Set of rules» του myClaim — ελεύθερο κείμενο ----
  network: string | null;
  triggerType: string | null;
  moment: string | null;
  validFor: string | null;
  library: string | null;
  workflows: string | null;
  triggeringRoles: string | null;
  clearTrafficLight: boolean;
  relevantForInvoicing: boolean;
  /** Το status / event (trigger) τρέχει αυτόματα */
  automatic: boolean;
  /** «Apply the set of rules only if the order has a valid status» */
  applyOnlyOnValidStatus: boolean;
  /** null = δεν έχει οριστεί: φαίνεται σε κάθε περιβάλλον */
  environmentId: number | null;
  myclaimId: string | null;
  /** αρχειοθετημένο («διαγραμμένο»): κρύβεται παντού, επανέρχεται */
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RulesetRuleRef {
  id: number;
  name: string;
  description: string | null;
  order: number;
}

export interface RulesetStepRef {
  id: number;
  name: string;
  workflow: { id: number; name: string };
}

export interface RulesetDetail extends Ruleset {
  /** myclaim.statuses: όπως στο myClaim (name null = έτοιμο status, ξέρουμε μόνο τον αριθμό)· οι πρώτες εισαγωγές είχαν μόνο αριθμούς */
  extra: { myclaim?: { statuses?: ({ id: string; name: string | null } | number)[] } } | null;
  rules: RulesetRuleRef[];
  steps: RulesetStepRef[];
  /** Πελάτες που έχουν το ruleset απευθείας */
  customers: CustomerRef[];
}

export interface Workflow {
  id: number;
  name: string;
  description: string | null;
  /** Πότε ενεργοποιείται (υποχρεωτικό για νέα workflows) */
  trigger: string | null;
  environmentId: number | null;
  createdAt: string;
  updatedAt: string;
}

export type StepShape = 'terminal' | 'process' | 'decision';
export type StepColor = 'blue' | 'green' | 'orange' | 'red' | 'purple' | 'gray';
/** Σχήματα βήματος στο διάγραμμα (null = αυτόματα από τις μεταβάσεις) */
export const STEP_SHAPES: { value: StepShape; label: string }[] = [
  { value: 'terminal', label: 'Αρχή / τέλος' },
  { value: 'process', label: 'Βήμα' },
  { value: 'decision', label: 'Απόφαση' },
];
/** Χρώματα βήματος (null = προεπιλογή) */
export const STEP_COLORS: { value: StepColor; label: string }[] = [
  { value: 'blue', label: 'Μπλε' },
  { value: 'green', label: 'Πράσινο' },
  { value: 'orange', label: 'Πορτοκαλί' },
  { value: 'red', label: 'Κόκκινο' },
  { value: 'purple', label: 'Μωβ' },
  { value: 'gray', label: 'Γκρι' },
];

export interface WorkflowStep {
  id: number;
  workflowId: number;
  name: string;
  order: number;
  description: string | null;
  shape: StepShape | null;
  color: StepColor | null;
}

export interface WorkflowDetail extends Workflow {
  environment: Environment | null;
  customers: Customer[];
  steps: WorkflowStep[];
  /** Αν το workflow φτιάχτηκε μέσα από αίτημα πελάτη (τότε δεν εμφανίζεται στα Workflows). */
  requestId: number | null;
  request: { id: number; title: string; customer: CustomerRef } | null;
}

// ---------- Αιτήματα πελάτη ----------
export type RequestStatus = 'todo' | 'in_progress' | 'on_hold' | 'done';
/** Σειρά, ετικέτα και χρώμα κάθε status (ίδια σειρά με το enum της βάσης). */
export const REQUEST_STATUSES: { value: RequestStatus; label: string; tone: 'neutral' | 'accent' | 'orange' | 'green' }[] = [
  { value: 'todo', label: 'To-do', tone: 'neutral' },
  { value: 'in_progress', label: 'In progress', tone: 'accent' },
  { value: 'on_hold', label: 'On hold', tone: 'orange' },
  { value: 'done', label: 'Done', tone: 'green' },
];
export const requestStatusMeta = (s: RequestStatus) => REQUEST_STATUSES.find((x) => x.value === s) ?? REQUEST_STATUSES[0];

export interface CustomerRequest {
  id: number;
  customerId: number;
  title: string;
  body: string;
  status: RequestStatus;
  /** Ποιος το έγραψε — το βάζει ο server από τη συνεδρία */
  author: string;
  createdAt: string;
  updatedAt: string;
  /** Workflow του αιτήματος (ζει μόνο εδώ, όχι στα Workflows του πελάτη) */
  workflow: { id: number; name: string; stepCount: number } | null;
}

export interface WorkflowGraph {
  workflow: { id: number; name: string };
  nodes: {
    id: number;
    name: string;
    order: number;
    description: string | null;
    /** Θέση στο διάγραμμα αν τη μετακίνησε κάποιος (null = αυτόματη διάταξη) */
    x: number | null;
    y: number | null;
    shape: StepShape | null;
    color: StepColor | null;
    rulesets: {
      id: number;
      name: string;
      applyOnlyOnValidStatus: boolean;
      rules: { id: number; name: string; description: string | null; order: number }[];
    }[];
  }[];
  /** roles: ρόλοι του myClaim που μπορούν να δώσουν την επόμενη κατάσταση ([] = δεν έχει οριστεί) */
  edges: { id: number; source: number; target: number; label: string | null; roles: string[] }[];
}

/** Προεπισκόπηση εισαγωγής workflow από markdown (POST /workflows/import/preview) */
export interface WorkflowImportPlan {
  errors: { line: number | null; message: string }[];
  name: { from: string | null; to: string } | null;
  trigger: { from: string | null; to: string } | null;
  steps: { added: string[]; missing: { id: number; name: string; rulesetCount: number }[] };
  transitions: {
    added: { from: string; to: string; roles: string[] }[];
    changed: { id: number; from: string; to: string; before: string[]; after: string[] }[];
    missing: { id: number; from: string; to: string; roles: string[] }[];
  };
  /** null σε νέο workflow */
  token: string | null;
  hasChanges: boolean;
}

export interface MyclaimImportItem {
  myclaimId: string;
  name: string;
  active: boolean;
  status: 'new' | 'changed' | 'same' | 'error';
  changes: string[];
  notes: string[];
}
export interface MyclaimImportRule extends MyclaimImportItem {
  ruleId: number | null;
  actionCount: number;
}
export interface MyclaimImportRuleset extends MyclaimImportItem {
  rulesetId: number | null;
  ruleCount: number;
  /** myClaim ids νέων rules του αρχείου που πρέπει να περάσουν μαζί */
  needs: string[];
  /** myClaim ids workflows του αρχείου που φέρνουν τα βήματά του: επιλέγονται μαζί του (αλλιώς δεν συνδέεται) */
  needsWorkflows: string[];
}

export interface MyclaimImportWorkflow extends MyclaimImportItem {
  /** το υπάρχον workflow του πελάτη που ενημερώνεται (null = νέο) */
  target: { id: number; name: string } | null;
  /** ταιριάζει ήδη με το myClaim ID του: ο προορισμός δεν αλλάζει */
  fixed: boolean;
  statusCount: number;
  transitionCount: number;
}

/** Προεπισκόπηση εισαγωγής rules, workflows και rulesets από myClaim (POST /rules/myclaim-import/preview) */
export interface MyclaimImportPlan {
  token: string;
  /** από ποιο myClaim είναι το αρχείο: prod = www.dat.de, test = gold.dat.de */
  environment: 'prod' | 'test';
  exportedAt: string | null;
  /** όσα δεν μπόρεσε να διαβάσει ο σελιδοδείκτης */
  warnings: string[];
  items: MyclaimImportRule[];
  rulesets: MyclaimImportRuleset[];
  workflows: MyclaimImportWorkflow[];
  workflowChoices: { id: number; name: string; myclaimId: string | null }[];
}

export interface ChangeLogEntry {
  id: number;
  entityType: string;
  entityId: number;
  action: string;
  reason: string | null;
  author: string;
  createdAt: string;
}

// ---------- Πελάτης (κεντρική σελίδα) ----------
/** Συνεργαζόμενος αριθμός. name/type = null όταν δεν υπάρχει (ακόμα) πελάτης με αυτόν τον αριθμό. */
export interface AssociatedCustomer {
  customerNumber: string;
  name: string | null;
  type: CustomerType | null;
}
export interface CustomerOverview extends Customer, CustomerDescription {
  associated: AssociatedCustomer[];
  /** αλφαβητικά */
  products: Product[];
  workflows: Pick<Workflow, 'id' | 'name' | 'description' | 'trigger' | 'environmentId' | 'updatedAt'>[];
  rules: RuleListItem[];
  rulesets: {
    id: number;
    name: string;
    description: string | null;
    trigger: string | null;
    environmentId: number | null;
    updatedAt: string;
    /** true όταν ο πελάτης έχει το ruleset απευθείας (όχι μόνο μέσω workflow) */
    direct: boolean;
    usedIn: { workflow: { id: number; name: string }; step: { id: number; name: string } }[];
  }[];
}

export interface CustomerHistoryEntry extends ChangeLogEntry {
  entityName: string | null;
  /** κενό = δεν ανήκει σε περιβάλλον (π.χ. αλλαγή στον πελάτη) */
  environmentIds: number[];
}

// ---------- Wiki ----------
export type WikiCategory = 'guide' | 'general' | 'rules';

export interface WikiArticleListItem {
  id: number;
  title: string;
  category: WikiCategory;
  updatedAt: string;
  excerpt: string;
}

export interface WikiArticle {
  id: number;
  title: string;
  category: WikiCategory;
  body: string;
  /** Πεδία όπως επικολλώνται από myClaim / weDAT (ελεύθερο κείμενο) — ζουν μόνο μέσα στο άρθρο */
  myclaimFields: string | null;
  wedatFields: string | null;
  createdAt: string;
  updatedAt: string;
  rules: { id: number; name: string; description: string | null }[];
}

export interface WikiSummary {
  articles: { id: number; title: string; category: WikiCategory; updatedAt: string }[];
  recent: { id: number; title: string; category: WikiCategory; updatedAt: string }[];
}

/** Rule ή ruleset με τη διαδρομή του: Πελάτης › Workflow › Status › Ruleset (όσα υπάρχουν). */
export interface SearchHit {
  id: number;
  name: string;
  path: { customer: { customerNumber: string; name: string } | null; parts: string[] } | null;
  morePaths: number;
}

export interface SearchResults {
  rulesets: SearchHit[];
  rules: SearchHit[];
  customers: Pick<Customer, 'id' | 'customerNumber' | 'name'>[];
  articles: { id: number; title: string; category: WikiCategory }[];
}

export interface User {
  id: number;
  email: string;
  role: Role;
  createdAt: string;
}

export interface ApiKey {
  id: number;
  name: string;
  role: Role;
  createdAt: string;
  lastUsedAt: string | null;
}
