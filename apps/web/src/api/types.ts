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
export type CustomerRef = Pick<Customer, 'id' | 'name' | 'customerNumber'>;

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
}

// ---------- Action Cards ----------
export type ActionLayout = 'http' | 'code' | 'rule_ref' | 'status' | 'text';

export interface ActionType {
  id: number;
  name: string;
  layout: ActionLayout;
  createdAt: string;
}

export interface RuleAction {
  id: string;
  typeName: string;
  layout: ActionLayout;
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
  customers: Customer[];
  environments: Environment[];
  rulesets: { id: number; name: string }[];
  currentVersion: RuleVersion | null;
  /** Rules που καλεί αυτό (Apply Rule στη νεότερη έκδοσή του) */
  calls: RuleRef[];
  /** Rules που καλούν αυτό στη νεότερη έκδοσή τους */
  calledBy: RuleRef[];
}

export type RuleRef = { id: number; name: string };

export interface Ruleset {
  id: number;
  name: string;
  description: string | null;
  /** Πότε τρέχει, αν όχι (μόνο) σε βήμα workflow — π.χ. «Εκχώρηση συνεργάτη» */
  trigger: string | null;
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
    rulesets: { id: number; name: string; rules: { id: number; name: string; description: string | null; order: number }[] }[];
  }[];
  edges: { id: number; source: number; target: number; label: string | null }[];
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
export interface CustomerOverview extends Customer {
  associated: AssociatedCustomer[];
  workflows: Pick<Workflow, 'id' | 'name' | 'description' | 'trigger' | 'environmentId' | 'updatedAt'>[];
  rules: (RuleListItem & { environmentIds: number[] })[];
  rulesets: {
    id: number;
    name: string;
    description: string | null;
    trigger: string | null;
    updatedAt: string;
    /** true όταν ο πελάτης έχει το ruleset απευθείας (όχι μόνο μέσω workflow) */
    direct: boolean;
    usedIn: { workflow: { id: number; name: string }; step: { id: number; name: string } }[];
  }[];
}

export interface CustomerHistoryEntry extends ChangeLogEntry {
  entityName: string | null;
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

export interface SearchResults {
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
