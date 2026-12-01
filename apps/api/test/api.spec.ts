import './setup-db';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { execSync } from 'child_process';
import request from 'supertest';
import { sql } from 'drizzle-orm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { DB } from '../src/db/db.module';

/** Το session cookie από ένα login response (μόνο το «όνομα=τιμή»). */
const sessionCookie = (res: request.Response) => {
  const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith('dp_session='));
  if (!raw) throw new Error('No session cookie');
  return raw.split(';')[0];
};

describe('Dev Portal API', () => {
  let app: INestApplication;
  let cookie: string;
  let db: any;

  beforeAll(async () => {
    const env = { ...process.env };
    execSync('npx ts-node scripts/migrate.ts', { env, stdio: 'ignore' });
    execSync('npx ts-node scripts/seed.ts', { env, stdio: 'ignore' });

    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    configureApp(app);
    await app.init();
    db = app.get(DB);

    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/login').send({ email: 'admin@example.com', password: 'admin123' }).expect(200);
    cookie = sessionCookie(res);
  }, 300_000); // migrate + seed μέσω ts-node: αργό σε φακέλους OneDrive / με antivirus

  afterAll(async () => { await app.close(); });

  const auth = () => ({ Cookie: cookie });

  describe('auth', () => {
    it('rejects requests without session or API key', async () => {
      await request(app.getHttpServer()).get('/api/v1/rules').expect(401);
    });
    it('rejects an invalid session cookie', async () => {
      await request(app.getHttpServer()).get('/api/v1/rules').set('Cookie', 'dp_session=nope').expect(401);
    });
    it('no longer accepts a Bearer header (the JWT lives only in the HttpOnly cookie)', async () => {
      const jwt = cookie.split('=')[1];
      await request(app.getHttpServer()).get('/api/v1/rules').set('Authorization', `Bearer ${jwt}`).expect(401);
    });
    it('rejects an invalid API key', async () => {
      await request(app.getHttpServer()).get('/api/v1/rules').set('X-API-Key', 'dp_wrong').expect(401);
    });
    it('rejects wrong password', async () => {
      await request(app.getHttpServer()).post('/api/v1/auth/login').send({ email: 'admin@example.com', password: 'bad' }).expect(401);
    });
    it('accepts a valid API key, and a viewer key cannot write', async () => {
      const created = await request(app.getHttpServer()).post('/api/v1/api-keys').set(auth()).send({ name: 'ci' }).expect(201);
      const key = created.body.key;
      await request(app.getHttpServer()).get('/api/v1/rules').set('X-API-Key', key).expect(200);
      await request(app.getHttpServer()).post('/api/v1/rules/1/versions').set('X-API-Key', key)
        .send({ code: 'x', reason: 'y' }).expect(403);
    });
  });

  describe('rule versions', () => {
    it('creates a new version instead of changing the old one', async () => {
      const before = await request(app.getHttpServer()).get('/api/v1/rules/1/versions/1').set(auth()).expect(200);
      const v = await request(app.getHttpServer()).post('/api/v1/rules/1/versions').set(auth())
        .send({ code: 'function v2(){}', reason: 'test v2' }).expect(201);
      expect(v.body.version).toBe(2);
      const after = await request(app.getHttpServer()).get('/api/v1/rules/1/versions/1').set(auth()).expect(200);
      expect(after.body.code).toBe(before.body.code);
    });

    it('rejects a version identical to the current one', async () => {
      await request(app.getHttpServer()).post('/api/v1/rules/1/versions').set(auth())
        .send({ code: 'function v2(){}', reason: 'dup' }).expect(409);
    });

    it('requires a reason', async () => {
      await request(app.getHttpServer()).post('/api/v1/rules/1/versions').set(auth()).send({ code: 'function v3(){}' }).expect(400);
    });

    it('the database itself blocks UPDATE and DELETE on rule_versions', async () => {
      // Το Drizzle τυλίγει το σφάλμα· το μήνυμα του PostgreSQL είναι στο error.cause
      const pgMessage = (q: Promise<unknown>) => q.then(() => 'no error', (e: any) => e.cause?.message ?? e.message);
      expect(await pgMessage(db.execute(sql`update rule_versions set code = 'hacked' where rule_id = 1`))).toMatch(/immutable/);
      expect(await pgMessage(db.execute(sql`delete from rule_versions where rule_id = 1`))).toMatch(/immutable/);
    });

    it('assigns unique version numbers under concurrent saves', async () => {
      const results = await Promise.all([1, 2, 3].map((i) =>
        request(app.getHttpServer()).post('/api/v1/rules/2/versions').set(auth()).send({ code: `c${i}`, reason: `r${i}` })));
      const versions = results.map((r) => r.body.version).sort();
      expect(versions).toEqual([2, 3, 4]);
    });
  });

  describe('copy rule / ruleset', () => {
    const server = () => app.getHttpServer();

    it('copies a rule: current version becomes v1 of the copy, with customers and environments; myclaimId not copied', async () => {
      const cust = await request(server()).post('/api/v1/customers').set(auth()).send({ customerNumber: '8300001', name: 'Copy cust 1', type: 'fleet' }).expect(201);
      const envs = await request(server()).get('/api/v1/environments').set(auth()).expect(200);
      const actions = [{ id: 'a1', typeName: 'Send Email', layout: 'text', title: 'Ειδοποίηση', content: 'Γεια' }];
      const src = await request(server()).post('/api/v1/rules').set(auth()).send({
        name: 'Copy Src', description: 'περιγραφή', myclaimId: 'MC-COPY-1', code: 'x = 1', triggerCondition: 'Status = A', actions,
        customerIds: [cust.body.id], environmentIds: [envs.body[0].id],
      }).expect(201);
      await request(server()).post(`/api/v1/rules/${src.body.id}/versions`).set(auth())
        .send({ code: 'x = 2', triggerCondition: 'Status = B', actions, reason: 'v2' }).expect(201);

      await request(server()).post(`/api/v1/rules/${src.body.id}/copy`).set(auth()).send({}).expect(400);
      await request(server()).post('/api/v1/rules/999999/copy').set(auth()).send({ name: 'x' }).expect(404);

      const copy = await request(server()).post(`/api/v1/rules/${src.body.id}/copy`).set(auth()).send({ name: 'Copy Dst' }).expect(201);
      expect(copy.body.id).not.toBe(src.body.id);
      expect(copy.body).toMatchObject({ name: 'Copy Dst', description: 'περιγραφή', myclaimId: null });
      expect(copy.body.currentVersion).toMatchObject({ version: 1, code: 'x = 2', triggerCondition: 'Status = B', actions });
      expect(copy.body.currentVersion.reason).toContain('Copy Src');
      expect(copy.body.customers.map((c: any) => c.id)).toEqual([cust.body.id]);
      expect(copy.body.environments.map((e: any) => e.id)).toEqual([envs.body[0].id]);

      // το αρχικο μενει ιδιο
      const again = await request(server()).get(`/api/v1/rules/${src.body.id}`).set(auth()).expect(200);
      expect(again.body).toMatchObject({ name: 'Copy Src', myclaimId: 'MC-COPY-1' });
      expect(again.body.currentVersion.version).toBe(2);
    });

    it('copies a ruleset: same rules in the same order and customers, but no workflow steps', async () => {
      const cust = await request(server()).post('/api/v1/customers').set(auth()).send({ customerNumber: '8300002', name: 'Copy cust 2', type: 'fleet' }).expect(201);
      const r1 = await request(server()).post('/api/v1/rules').set(auth()).send({ name: 'RS copy r1', code: '1' }).expect(201);
      const r2 = await request(server()).post('/api/v1/rules').set(auth()).send({ name: 'RS copy r2', code: '2' }).expect(201);
      const wf = await request(server()).post('/api/v1/workflows').set(auth()).send({ name: 'RS copy wf', trigger: 'πάντα' }).expect(201);
      const step = await request(server()).post(`/api/v1/workflows/${wf.body.id}/steps`).set(auth()).send({ name: 'S', order: 1 }).expect(201);
      const src = await request(server()).post('/api/v1/rulesets').set(auth()).send({
        name: 'RS Src', description: 'd', trigger: 'Εκχώρηση', ruleIds: [r2.body.id, r1.body.id], customerIds: [cust.body.id], stepIds: [step.body.id],
      }).expect(201);

      const copy = await request(server()).post(`/api/v1/rulesets/${src.body.id}/copy`).set(auth()).send({ name: 'RS Dst' }).expect(201);
      expect(copy.body).toMatchObject({ name: 'RS Dst', description: 'd', trigger: 'Εκχώρηση' });
      expect(copy.body.rules.map((r: any) => r.id)).toEqual([r2.body.id, r1.body.id]);
      expect(copy.body.customers.map((c: any) => c.id)).toEqual([cust.body.id]);
      expect(copy.body.steps).toEqual([]);
      await request(server()).post('/api/v1/rulesets/999999/copy').set(auth()).send({ name: 'x' }).expect(404);
    });
  });

  describe('changelog', () => {
    it('writes an entry with author and reason for every new version', async () => {
      const res = await request(app.getHttpServer()).get('/api/v1/changelog?entityType=Rule&entityId=1').set(auth()).expect(200);
      const entry = res.body.items.find((e: any) => e.action === 'version 2');
      expect(entry).toMatchObject({ reason: 'test v2', author: 'admin@example.com' });
    });

    it('writes an entry when a rule is created', async () => {
      const r = await request(app.getHttpServer()).post('/api/v1/rules').set(auth())
        .send({ name: 'newRule', code: 'function n(){}', customerIds: [1], environmentIds: [1] }).expect(201);
      expect(r.body.currentVersion.version).toBe(1);
      const res = await request(app.getHttpServer()).get(`/api/v1/changelog?entityType=Rule&entityId=${r.body.id}`).set(auth());
      expect(res.body.items[0].action).toBe('create');
    });
  });

  describe('workflow graph', () => {
    it('returns steps, edges and the rules running at each step', async () => {
      const res = await request(app.getHttpServer()).get('/api/v1/workflows/1/graph').set(auth()).expect(200);
      expect(res.body.nodes).toHaveLength(5);
      expect(res.body.edges.length).toBeGreaterThanOrEqual(4);
      const first = res.body.nodes[0];
      expect(first.rulesets[0].rules.map((r: any) => r.name)).toEqual(['validateVin', 'setDefaultExpert']);
    });
  });

  describe('workflow diagram layout', () => {
    const server = () => app.getHttpServer();
    it('saves dragged step positions without reason or history, and resets them', async () => {
      const wf = await request(server()).post('/api/v1/workflows').set(auth()).send({ name: 'Layout wf', trigger: 'πάντα' }).expect(201);
      const a = await request(server()).post(`/api/v1/workflows/${wf.body.id}/steps`).set(auth()).send({ name: 'A', order: 1 }).expect(201);
      const b = await request(server()).post(`/api/v1/workflows/${wf.body.id}/steps`).set(auth()).send({ name: 'B', order: 2 }).expect(201);
      const before = await request(server()).get('/api/v1/changelog?pageSize=1').set(auth()).expect(200);

      const g = await request(server()).put(`/api/v1/workflows/${wf.body.id}/layout`).set(auth())
        .send({ positions: [{ stepId: a.body.id, x: 120, y: 40 }] }).expect(200);
      expect(g.body.nodes.find((n: any) => n.id === a.body.id)).toMatchObject({ x: 120, y: 40 });
      expect(g.body.nodes.find((n: any) => n.id === b.body.id)).toMatchObject({ x: null, y: null });

      const after = await request(server()).get('/api/v1/changelog?pageSize=1').set(auth()).expect(200);
      expect(after.body.total).toBe(before.body.total); // μόνο εμφάνιση: όχι στο ιστορικό

      await request(server()).put(`/api/v1/workflows/${wf.body.id}/layout`).set(auth()).send({ positions: [{ stepId: 1, x: 1, y: 1 }] }).expect(400); // ξένο βήμα
      await request(server()).put(`/api/v1/workflows/${wf.body.id}/layout`).set(auth()).send({ positions: [{ stepId: a.body.id, x: -5, y: 1 }] }).expect(400);

      const reset = await request(server()).delete(`/api/v1/workflows/${wf.body.id}/layout`).set(auth()).expect(200);
      expect(reset.body.nodes.every((n: any) => n.x === null && n.y === null)).toBe(true);
    });

    it('shape and color need no reason; deleting a step removes its transitions', async () => {
      const wf = await request(server()).post('/api/v1/workflows').set(auth()).send({ name: 'Look wf', trigger: 'πάντα' }).expect(201);
      const a = await request(server()).post(`/api/v1/workflows/${wf.body.id}/steps`).set(auth()).send({ name: 'A', order: 1, color: 'green' }).expect(201);
      const b = await request(server()).post(`/api/v1/workflows/${wf.body.id}/steps`).set(auth()).send({ name: 'B', order: 2 }).expect(201);
      expect(a.body.color).toBe('green');
      await request(server()).post(`/api/v1/workflows/${wf.body.id}/transitions`).set(auth()).send({ fromStepId: a.body.id, toStepId: b.body.id }).expect(201);
      // διπλή μετάβαση -> 409· προς τον εαυτό του επιτρέπεται (μία φορά)
      await request(server()).post(`/api/v1/workflows/${wf.body.id}/transitions`).set(auth()).send({ fromStepId: a.body.id, toStepId: b.body.id }).expect(409);
      await request(server()).post(`/api/v1/workflows/${wf.body.id}/transitions`).set(auth()).send({ fromStepId: a.body.id, toStepId: a.body.id }).expect(201);
      await request(server()).post(`/api/v1/workflows/${wf.body.id}/transitions`).set(auth()).send({ fromStepId: a.body.id, toStepId: a.body.id }).expect(409);

      const steps = `/api/v1/workflows/${wf.body.id}/steps`;
      await request(server()).patch(`${steps}/${b.body.id}`).set(auth()).send({ shape: 'decision', color: 'purple' }).expect(200);
      await request(server()).patch(`${steps}/${b.body.id}`).set(auth()).send({ color: 'pink' }).expect(400);
      await request(server()).patch(`${steps}/${b.body.id}`).set(auth()).send({ name: 'B2', color: 'red' }).expect(400); // όνομα θέλει reason
      await request(server()).patch(`${steps}/${b.body.id}`).set(auth()).send({}).expect(400);
      let g = await request(server()).get(`/api/v1/workflows/${wf.body.id}/graph`).set(auth()).expect(200);
      expect(g.body.nodes.find((n: any) => n.id === b.body.id)).toMatchObject({ shape: 'decision', color: 'purple' });
      // πίσω στο αυτόματο
      await request(server()).patch(`${steps}/${b.body.id}`).set(auth()).send({ shape: null, color: null }).expect(200);

      await request(server()).delete(`${steps}/${a.body.id}`).set(auth()).expect(200);
      await request(server()).delete(`${steps}/${a.body.id}`).set(auth()).expect(404);
      g = await request(server()).get(`/api/v1/workflows/${wf.body.id}/graph`).set(auth()).expect(200);
      expect(g.body.nodes).toEqual([expect.objectContaining({ id: b.body.id, shape: null, color: null })]);
      expect(g.body.edges).toEqual([]);
      const log = await request(server()).get(`/api/v1/changelog?entityType=Workflow&entityId=${wf.body.id}`).set(auth()).expect(200);
      expect(log.body.items.map((e: any) => e.action)).toContain('delete step "A"');
    });
  });

  describe('workflows per customer', () => {
    const server = () => app.getHttpServer();

    it('requires "when it activates" (trigger) for a new workflow', async () => {
      await request(server()).post('/api/v1/workflows').set(auth()).send({ name: 'No trigger', customerIds: [1] }).expect(400);
      await request(server()).post('/api/v1/workflows').set(auth()).send({ name: 'Empty', trigger: '', customerIds: [1] }).expect(400);
    });

    it('a customer can have many workflows, each with its own trigger', async () => {
      await request(server()).post('/api/v1/workflows').set(auth())
        .send({ name: 'Χωρίς deeplink', trigger: 'Φάκελος χωρίς deeplink', customerIds: [1] }).expect(201);
      const res = await request(server()).get('/api/v1/customers/9000001').set(auth()).expect(200);
      expect(res.body.workflows.length).toBeGreaterThanOrEqual(2);
      expect(res.body.workflows.find((w: any) => w.name === 'Χωρίς deeplink').trigger).toBe('Φάκελος χωρίς deeplink');
    });

    it('updates step notes (with reason) and exposes them in the graph', async () => {
      const graph = await request(server()).get('/api/v1/workflows/1/graph').set(auth()).expect(200);
      const step = graph.body.nodes[1];
      await request(server()).patch(`/api/v1/workflows/1/steps/${step.id}`).set(auth()).send({ description: 'x' }).expect(400);
      await request(server()).patch(`/api/v1/workflows/1/steps/${step.id}`).set(auth())
        .send({ description: 'Αλλαγή μέσω web service από το 400', reason: 'τεκμηρίωση' }).expect(200);
      await request(server()).patch(`/api/v1/workflows/2/steps/${step.id}`).set(auth()).send({ name: 'x', reason: 'r' }).expect(404);
      const after = await request(server()).get('/api/v1/workflows/1/graph').set(auth()).expect(200);
      expect(after.body.nodes[1].description).toBe('Αλλαγή μέσω web service από το 400');
    });
  });

  describe('customers', () => {
    const server = () => app.getHttpServer();

    it('renames a customer (reason required, number stays 7 digits)', async () => {
      await request(server()).post('/api/v1/customers').set(auth()).send({ customerNumber: '5555555', name: 'Old', type: 'fleet' }).expect(201);
      await request(server()).patch('/api/v1/customers/5555555').set(auth()).send({ name: 'New' }).expect(400);
      await request(server()).patch('/api/v1/customers/5555555').set(auth()).send({ customerNumber: '555', reason: 'r' }).expect(400);
      await request(server()).patch('/api/v1/customers/5555555').set(auth()).send({ customerNumber: '9000002', reason: 'r' }).expect(409);
      const r = await request(server()).patch('/api/v1/customers/5555555').set(auth()).send({ name: 'New', reason: 'r' }).expect(200);
      expect(r.body.name).toBe('New');
    });

    it('requires a valid customer type (role) on create, allows changing it', async () => {
      await request(server()).post('/api/v1/customers').set(auth()).send({ customerNumber: '6666666', name: 'No type' }).expect(400);
      await request(server()).post('/api/v1/customers').set(auth()).send({ customerNumber: '6666666', name: 'Bad', type: 'garage' }).expect(400);
      const c = await request(server()).post('/api/v1/customers').set(auth())
        .send({ customerNumber: '6666666', name: 'Typed', type: 'manufacturer' }).expect(201);
      expect(c.body.type).toBe('manufacturer');
      await request(server()).patch('/api/v1/customers/6666666').set(auth()).send({ type: 'garage', reason: 'r' }).expect(400);
      const u = await request(server()).patch('/api/v1/customers/6666666').set(auth()).send({ type: 'bodyshop', reason: 'r' }).expect(200);
      expect(u.body.type).toBe('bodyshop');
      const o = await request(server()).get('/api/v1/customers/6666666').set(auth()).expect(200);
      expect(o.body.type).toBe('bodyshop');
      // και η βαση δεν δεχεται πελατη χωρις ρολο
      const pg = await db.execute(sql`insert into customers (customer_number, name) values ('6666667', 'raw')`)
        .then(() => 'no error', (e: any) => e.cause?.message ?? e.message);
      expect(pg).toMatch(/null value in column "type"/);
    });

    it('associated customer numbers: shown on both sides, replaced on update, follow a renumber', async () => {
      // ο 8100003 δεν υπαρχει ακομα στο portal
      await request(server()).post('/api/v1/customers').set(auth())
        .send({ customerNumber: '8100001', name: 'Assoc A', type: 'fleet', associatedNumbers: ['8100003', '12'] }).expect(400);
      await request(server()).post('/api/v1/customers').set(auth())
        .send({ customerNumber: '8100001', name: 'Assoc A', type: 'fleet', associatedNumbers: ['8100003', '8100003', '8100001'] }).expect(201);
      let a = await request(server()).get('/api/v1/customers/8100001').set(auth()).expect(200);
      expect(a.body.associated).toEqual([{ customerNumber: '8100003', name: null, type: null }]); // χωρις διπλα, χωρις τον εαυτο του

      // ο B δηλωνει τον A → φαινεται και στον A, με ονομα και ρολο
      await request(server()).post('/api/v1/customers').set(auth())
        .send({ customerNumber: '8100002', name: 'Assoc B', type: 'expert', associatedNumbers: ['8100001'] }).expect(201);
      a = await request(server()).get('/api/v1/customers/8100001').set(auth()).expect(200);
      expect(a.body.associated).toEqual([
        { customerNumber: '8100002', name: 'Assoc B', type: 'expert' },
        { customerNumber: '8100003', name: null, type: null },
      ]);

      // ο 8100003 δημιουργειται αργοτερα: βλεπει ηδη τον A (το create δεν σβηνει οσους τον ειχαν δηλωσει)
      await request(server()).post('/api/v1/customers').set(auth()).send({ customerNumber: '8100003', name: 'Assoc C', type: 'bodyshop' }).expect(201);
      const cc = await request(server()).get('/api/v1/customers/8100003').set(auth()).expect(200);
      expect(cc.body.associated.map((x: any) => x.customerNumber)).toEqual(['8100001']);

      // ο A κραταει μονο τον C → η συνδεση με τον B σβηνεται και από τις δυο μεριες
      await request(server()).patch('/api/v1/customers/8100001').set(auth()).send({ associatedNumbers: ['8100003'], reason: 'r' }).expect(200);
      const b = await request(server()).get('/api/v1/customers/8100002').set(auth()).expect(200);
      expect(b.body.associated).toEqual([]);

      // αλλαγη αριθμου του C → ο A δειχνει στον νεο αριθμο
      await request(server()).patch('/api/v1/customers/8100003').set(auth()).send({ customerNumber: '8100009', reason: 'r' }).expect(200);
      a = await request(server()).get('/api/v1/customers/8100001').set(auth()).expect(200);
      expect(a.body.associated.map((x: any) => x.customerNumber)).toEqual(['8100009']);

      // PATCH χωρις associatedNumbers δεν πειραζει τη λιστα
      await request(server()).patch('/api/v1/customers/8100001').set(auth()).send({ name: 'Assoc A2', reason: 'r' }).expect(200);
      a = await request(server()).get('/api/v1/customers/8100001').set(auth()).expect(200);
      expect(a.body.associated.map((x: any) => x.customerNumber)).toEqual(['8100009']);
    });

    it('accepts only 7-digit customer numbers (API and database)', async () => {
      for (const bad of ['123456', '12345678', '12345a7', ' 1234567']) {
        await request(server()).post('/api/v1/customers').set(auth()).send({ customerNumber: bad, name: 'X', type: 'fleet' }).expect(400);
      }
      await request(server()).post('/api/v1/customers').set(auth()).send({ customerNumber: '1234567', name: 'Seven', type: 'expert' }).expect(201);
      const pgMessage = await db.execute(sql`insert into customers (customer_number, name, type) values ('123', 'raw', 'fleet')`)
        .then(() => 'no error', (e: any) => e.cause?.message ?? e.message);
      expect(pgMessage).toMatch(/customer_number_7_digits/);
    });

    it('returns workflows, rules, rulesets (via workflows) and snippets for a customer number', async () => {
      const res = await request(server()).get('/api/v1/customers/9000001').set(auth()).expect(200);
      expect(res.body.name).toBe('Demo Insurance A');
      expect(res.body.workflows.map((w: any) => w.name)).toContain('Demo Claim Flow');
      expect(res.body.rules.map((r: any) => r.name)).toEqual(expect.arrayContaining(['validateVin', 'approvalLimit']));
      expect(res.body.rulesets.map((r: any) => r.name)).toEqual(['RS_Costing', 'RS_Create']);
      const costing = res.body.rulesets.find((r: any) => r.name === 'RS_Costing');
      expect(costing.usedIn.map((u: any) => u.step.name)).toEqual(['Κοστολόγηση', 'Έγκριση']);
      expect(res.body.snippets).toBeUndefined();
      expect(res.body.gitUrl).toBe('https://git.example.com/demo/insurance-a');
      expect(res.body.rules.find((r: any) => r.name === 'validateVin').environmentIds).toEqual([1, 2]);
    });

    it('customer B sees the shared workflow but not A-only rules', async () => {
      const res = await request(server()).get('/api/v1/customers/9000002').set(auth()).expect(200);
      expect(res.body.workflows).toHaveLength(1);
      expect(res.body.rules).toHaveLength(0);
    });

    it('rejects malformed numbers and 404s unknown ones', async () => {
      await request(server()).get('/api/v1/customers/12345').set(auth()).expect(400);
      await request(server()).get('/api/v1/customers/7654321').set(auth()).expect(404);
    });

    it('searches customer numbers by prefix', async () => {
      const res = await request(server()).get('/api/v1/customers?search=90000').set(auth()).expect(200);
      expect(res.body.items.map((c: any) => c.customerNumber)).toEqual(['9000001', '9000002']);
    });
  });

  describe('wiki', () => {
    const server = () => app.getHttpServer();

    it('creates, searches and updates articles (update needs a reason)', async () => {
      const a = await request(server()).post('/api/v1/wiki/articles').set(auth())
        .send({ title: 'Deeplink σε claim', category: 'guide', body: 'Βήμα 1: άνοιξε το myClaim' }).expect(201);
      const found = await request(server()).get('/api/v1/wiki/articles?search=myclaim&category=guide').set(auth()).expect(200);
      expect(found.body.items.map((x: any) => x.id)).toContain(a.body.id);
      await request(server()).patch(`/api/v1/wiki/articles/${a.body.id}`).set(auth()).send({ body: 'νέο' }).expect(400);
      await request(server()).patch(`/api/v1/wiki/articles/${a.body.id}`).set(auth()).send({ body: 'νέο', reason: 'διόρθωση' }).expect(200);
      const log = await request(server()).get(`/api/v1/changelog?entityType=WikiArticle&entityId=${a.body.id}`).set(auth());
      expect(log.body.items.map((e: any) => e.action)).toEqual(['update', 'create']);
    });

    it('links required rules to an article', async () => {
      const a = await request(server()).post('/api/v1/wiki/articles').set(auth())
        .send({ title: 'Ρύθμιση Deeplink', category: 'guide', body: '1. …', ruleIds: [1] }).expect(201);
      expect(a.body.rules.map((r: any) => r.name)).toEqual(['validateVin']);
      expect(a.body).not.toHaveProperty('fields');
      const upd = await request(server()).patch(`/api/v1/wiki/articles/${a.body.id}`).set(auth())
        .send({ ruleIds: [], reason: 'χωρίς rules' }).expect(200);
      expect(upd.body.rules).toEqual([]);
      await request(server()).post('/api/v1/wiki/articles').set(auth())
        .send({ title: 'x', category: 'guide', body: '', ruleIds: [99999] }).expect(400);
    });

    it('stores pasted myClaim / weDAT fields and required rules on an article', async () => {
      const myclaim = 'vin\tΑριθμός πλαισίου\ndeeplinkToken\tToken';
      const a = await request(server()).post('/api/v1/wiki/articles').set(auth())
        .send({ title: 'Deeplink', category: 'guide', body: '## Βήματα', myclaimFields: myclaim, wedatFields: 'DossierId', ruleIds: [1, 3] })
        .expect(201);
      const got = await request(server()).get(`/api/v1/wiki/articles/${a.body.id}`).set(auth()).expect(200);
      expect(got.body.myclaimFields).toBe(myclaim); // αυτούσιο, με tabs
      expect(got.body.wedatFields).toBe('DossierId');
      expect(got.body.rules).toEqual([
        { id: 1, name: 'validateVin', description: expect.any(String) },
        { id: 3, name: 'approvalLimit', description: expect.any(String) },
      ]);

      // κενό → null· ό,τι δεν στέλνεται μένει ίδιο
      const upd = await request(server()).patch(`/api/v1/wiki/articles/${a.body.id}`).set(auth())
        .send({ wedatFields: '  ', reason: 'χωρίς weDAT' }).expect(200);
      expect(upd.body.wedatFields).toBeNull();
      expect(upd.body.myclaimFields).toBe(myclaim);
      expect(upd.body.rules).toHaveLength(2);

      // η αναζήτηση βρίσκει και κείμενο μέσα στα επικολλημένα πεδία (Spotlight και λίστα άρθρων)
      const found = await request(server()).get('/api/v1/search?q=deeplinkToken').set(auth()).expect(200);
      expect(found.body.articles.map((x: any) => x.id)).toContain(a.body.id);
      const listed = await request(server()).get('/api/v1/wiki/articles?search=deeplinkToken').set(auth()).expect(200);
      expect(listed.body.items.map((x: any) => x.id)).toContain(a.body.id);
    });

    it('keeps trailing letters and strips only trailing whitespace from pasted fields', async () => {
      const a = await request(server()).post('/api/v1/wiki/articles').set(auth())
        .send({ title: 'Trailing', category: 'general', body: '', wedatFields: 'DossierIds  \n' }).expect(201);
      expect(a.body.wedatFields).toBe('DossierIds');
    });

    it('summary lists articles for the sidebar', async () => {
      const res = await request(server()).get('/api/v1/wiki/summary').set(auth()).expect(200);
      expect(res.body.articles.map((a: any) => a.title)).toContain('Ρύθμιση Deeplink');
      expect(res.body).not.toHaveProperty('fieldCounts');
    });

    it('rejects unknown categories; the separate field catalog is gone', async () => {
      await request(server()).post('/api/v1/wiki/articles').set(auth()).send({ title: 'x', category: 'nope', body: '' }).expect(400);
      await request(server()).get('/api/v1/wiki/fields').set(auth()).expect(404);
    });
  });

  describe('action types (creatable)', () => {
    const server = () => app.getHttpServer();

    it('ships the four defaults and lets editors add new ones (case-insensitive unique)', async () => {
      const list = await request(server()).get('/api/v1/action-types').set(auth()).expect(200);
      expect(list.body.map((t: any) => [t.name, t.layout])).toEqual([
        ['Call Up URL', 'http'], ['Save Template Fields', 'code'], ['Apply Rule', 'rule_ref'], ['Change Status', 'status'],
      ]);
      const created = await request(server()).post('/api/v1/action-types').set(auth()).send({ name: '  Send   Email ' }).expect(201);
      expect(created.body).toMatchObject({ name: 'Send Email', layout: 'text' });
      await request(server()).post('/api/v1/action-types').set(auth()).send({ name: 'send email', layout: 'code' }).expect(409);
      await request(server()).post('/api/v1/action-types').set(auth()).send({ name: 'X', layout: 'sql' }).expect(400);
      const found = await request(server()).get('/api/v1/action-types?search=mail').set(auth()).expect(200);
      expect(found.body.map((t: any) => t.name)).toEqual(['Send Email']);
    });
  });

  describe('rule versions with actions', () => {
    const server = () => app.getHttpServer();
    const http = {
      id: 'h1', typeName: 'Call Up URL', layout: 'http', title: 'Generate Token', method: 'POST JSON',
      url: 'https://partner.example.com/token', headers: 'Content-Type: application/json', request: '{"a":1}', response: '{"t":"x"}',
    };

    it('the seed rule keeps its trigger and ordered actions', async () => {
      const list = await request(server()).get('/api/v1/rules?search=sendToPartner').set(auth()).expect(200);
      const rule = await request(server()).get(`/api/v1/rules/${list.body.items[0].id}`).set(auth()).expect(200);
      expect(rule.body.currentVersion.triggerCondition).toBe('Status = Deeplink Completed');
      expect(rule.body.currentVersion.actions.map((a: any) => a.layout)).toEqual(['http', 'code', 'rule_ref', 'status']);
      expect(rule.body.currentVersion.code).toBe('');
    });

    it('creates a version with trigger + actions; identical content is a 409, any change is a new version', async () => {
      const r = await request(server()).post('/api/v1/rules').set(auth()).send({ name: 'deeplinkFlow' }).expect(201);
      expect(r.body.currentVersion.code).toBe(''); // placeholder rule: μόνο όνομα

      const v2 = await request(server()).post(`/api/v1/rules/${r.body.id}/versions`).set(auth())
        .send({
          triggerCondition: ' Status = Deeplink Completed ',
          actions: [http, { id: 'r1', typeName: 'Apply Rule', layout: 'rule_ref', targetRuleId: 1, targetRuleName: 'λάθος όνομα' }],
          reason: 'ενέργειες',
        }).expect(201);
      expect(v2.body.version).toBe(2);
      expect(v2.body.triggerCondition).toBe('Status = Deeplink Completed');
      expect(v2.body.actions[1].targetRuleName).toBe('validateVin'); // από τη βάση, όχι από τον client

      // ίδιο περιεχόμενο (άλλη σειρά κλειδιών, κενά πεδία) → 409
      const { response, title, ...rest } = http;
      await request(server()).post(`/api/v1/rules/${r.body.id}/versions`).set(auth())
        .send({
          triggerCondition: 'Status = Deeplink Completed',
          actions: [{ response, title, content: '', ...rest }, { layout: 'rule_ref', id: 'r1', typeName: 'Apply Rule', targetRuleId: 1 }],
          reason: 'ίδιο',
        }).expect(409);

      // αλλαγή μόνο στο Response της ενέργειας #1 → νέα έκδοση
      const v3 = await request(server()).post(`/api/v1/rules/${r.body.id}/versions`).set(auth())
        .send({
          triggerCondition: 'Status = Deeplink Completed',
          actions: [{ ...http, response: '{"t":"y"}' }, { id: 'r1', typeName: 'Apply Rule', layout: 'rule_ref', targetRuleId: 1 }],
          reason: 'νέο response',
        }).expect(201);
      expect(v3.body.version).toBe(3);

      // αλλαγή μόνο στο trigger → νέα έκδοση
      await request(server()).post(`/api/v1/rules/${r.body.id}/versions`).set(auth())
        .send({ triggerCondition: 'Status = Closed', actions: v3.body.actions, reason: 'trigger' }).expect(201);

      // οι παλιές εκδόσεις μένουν ίδιες
      const old = await request(server()).get(`/api/v1/rules/${r.body.id}/versions/2`).set(auth()).expect(200);
      expect(old.body.actions[0].response).toBe('{"t":"x"}');
    });

    it('rule chain: calls / calledBy follow the latest version only', async () => {
      const ruleB = await request(server()).post('/api/v1/rules').set(auth()).send({ name: 'chainB' }).expect(201);
      const ruleA = await request(server()).post('/api/v1/rules').set(auth()).send({ name: 'chainA' }).expect(201);
      const apply = (targetRuleId: number, id = 'ap') => ({ id, typeName: 'Apply Rule', layout: 'rule_ref', targetRuleId });

      // A → B (δύο φορές το B, μία το validateVin, και ένα self-reference που αγνοείται)
      await request(server()).post(`/api/v1/rules/${ruleA.body.id}/versions`).set(auth())
        .send({ actions: [apply(ruleB.body.id, 'x1'), apply(1, 'x2'), apply(ruleB.body.id, 'x3'), apply(ruleA.body.id, 'x4')], reason: 'σύνδεση' })
        .expect(201);
      const a = await request(server()).get(`/api/v1/rules/${ruleA.body.id}`).set(auth()).expect(200);
      expect(a.body.calls).toEqual([{ id: ruleB.body.id, name: 'chainB' }, { id: 1, name: 'validateVin' }]);
      expect(a.body.calledBy).toEqual([]);
      const b = await request(server()).get(`/api/v1/rules/${ruleB.body.id}`).set(auth()).expect(200);
      expect(b.body.calledBy).toEqual([{ id: ruleA.body.id, name: 'chainA' }]);
      expect(b.body.calls).toEqual([]);

      // νέα έκδοση του A χωρίς τη σύνδεση → η αλυσίδα ενημερώνεται (η παλιά έκδοση δεν μετράει)
      await request(server()).post(`/api/v1/rules/${ruleA.body.id}/versions`).set(auth())
        .send({ actions: [apply(1, 'x2')], reason: 'χωρίς B' }).expect(201);
      const b2 = await request(server()).get(`/api/v1/rules/${ruleB.body.id}`).set(auth()).expect(200);
      expect(b2.body.calledBy).toEqual([]);
      const a2 = await request(server()).get(`/api/v1/rules/${ruleA.body.id}`).set(auth()).expect(200);
      expect(a2.body.calls).toEqual([{ id: 1, name: 'validateVin' }]);
      const vin = await request(server()).get('/api/v1/rules/1').set(auth()).expect(200);
      expect(vin.body.calledBy.map((r: any) => r.name)).toEqual(expect.arrayContaining(['chainA', 'sendToPartner']));
    });

    it('validates actions', async () => {
      const post = (actions: unknown[]) =>
        request(server()).post('/api/v1/rules/2/versions').set(auth()).send({ actions, reason: 'x' });
      await post([{ id: 'a', typeName: 'X', layout: 'sql' }]).expect(400); // άγνωστο layout
      await post([{ id: 'a', typeName: 'X', layout: 'text', evil: true }]).expect(400); // άγνωστο πεδίο
      await post([{ id: 'a', typeName: '', layout: 'text' }]).expect(400);
      await post([{ id: 'a', typeName: 'X', layout: 'text' }, { id: 'a', typeName: 'Y', layout: 'text' }]).expect(400); // διπλό id
      await post([{ id: 'a', typeName: 'Apply Rule', layout: 'rule_ref', targetRuleId: 99999 }]).expect(400);
    });
  });

  describe('customer git url', () => {
    const server = () => app.getHttpServer();

    it('accepts only http(s) URLs and can be cleared', async () => {
      await request(server()).post('/api/v1/customers').set(auth()).send({ customerNumber: '3333333', name: 'G', type: 'bodyshop', gitUrl: 'not a url' }).expect(400);
      await request(server()).post('/api/v1/customers').set(auth()).send({ customerNumber: '3333333', name: 'G', type: 'bodyshop', gitUrl: 'ftp://x.example.com/r' }).expect(400);
      const c = await request(server()).post('/api/v1/customers').set(auth())
        .send({ customerNumber: '3333333', name: 'G', type: 'bodyshop', gitUrl: 'https://gitlab.example.com/dat/g' }).expect(201);
      expect(c.body.gitUrl).toBe('https://gitlab.example.com/dat/g');
      await request(server()).patch('/api/v1/customers/3333333').set(auth()).send({ gitUrl: 'javascript:alert(1)', reason: 'r' }).expect(400);
      const cleared = await request(server()).patch('/api/v1/customers/3333333').set(auth()).send({ gitUrl: '', reason: 'r' }).expect(200);
      expect(cleared.body.gitUrl).toBeNull();
    });
  });

  describe('customer history', () => {
    const server = () => app.getHttpServer();

    it('contains only changes of the customer, its workflows, rules and the rulesets of its workflows', async () => {
      // rule μόνο του πελάτη B — δεν πρέπει να φανεί στο ιστορικό του A
      const other = await request(server()).post('/api/v1/rules').set(auth())
        .send({ name: 'onlyB', code: 'function b(){}', customerIds: [2] }).expect(201);
      await request(server()).patch('/api/v1/rulesets/1').set(auth()).send({ description: 'αλλαγή', reason: 'για το ιστορικό' }).expect(200);
      await request(server()).patch('/api/v1/customers/9000001').set(auth()).send({ name: 'Demo Insurance A', reason: 'ιστορικό πελάτη' }).expect(200);

      const res = await request(server()).get('/api/v1/customers/9000001/history?pageSize=100').set(auth()).expect(200);
      const keys = res.body.items.map((e: any) => `${e.entityType}:${e.entityId}`);
      expect(keys).toContain('Ruleset:1');
      expect(keys).toContain('Customer:1');
      expect(keys).toContain('Rule:1');
      expect(keys).not.toContain(`Rule:${other.body.id}`);
      expect(res.body.items.find((e: any) => e.entityType === 'Ruleset').entityName).toBe('RS_Create');
      expect(res.body.items.every((e: any) => ['Customer', 'Workflow', 'Rule', 'Ruleset'].includes(e.entityType))).toBe(true);
    });

    it('filters by environment', async () => {
      // test (id 1): το Demo Claim Flow είναι prod → κανένα workflow· τα seed rules είναι και στα δύο
      const res = await request(server()).get('/api/v1/customers/9000001/history?environmentId=1&pageSize=100').set(auth()).expect(200);
      expect(res.body.items.some((e: any) => e.entityType === 'Workflow')).toBe(false);
      expect(res.body.items.some((e: any) => e.entityType === 'Ruleset')).toBe(false);
      expect(res.body.items.some((e: any) => e.entityType === 'Rule')).toBe(true);
    });
  });

  describe('rulesets that belong directly to a customer', () => {
    const server = () => app.getHttpServer();

    it('shows a ruleset with no workflow step under the customer, with its trigger', async () => {
      const rs = await request(server()).post('/api/v1/rulesets').set(auth())
        .send({ name: 'RS_PartnerAssign', trigger: 'Εκχώρηση συνεργάτη', customerIds: [2], ruleIds: [1] }).expect(201);
      expect(rs.body.trigger).toBe('Εκχώρηση συνεργάτη');
      expect(rs.body.customers.map((c: any) => c.customerNumber)).toEqual(['9000002']);
      expect(rs.body.steps).toEqual([]);

      const cust = await request(server()).get('/api/v1/customers/9000002').set(auth()).expect(200);
      const found = cust.body.rulesets.find((r: any) => r.id === rs.body.id);
      expect(found).toMatchObject({ direct: true, trigger: 'Εκχώρηση συνεργάτη', usedIn: [] });

      // ανήκει σε πελάτη → όχι στο «Όλα»
      const orphans = await request(server()).get('/api/v1/rulesets?withoutCustomer=true&pageSize=100').set(auth()).expect(200);
      expect(orphans.body.items.map((r: any) => r.id)).not.toContain(rs.body.id);

      // κενό trigger → null, αφαίρεση πελάτη → εμφανίζεται στο «Όλα»
      const upd = await request(server()).patch(`/api/v1/rulesets/${rs.body.id}`).set(auth())
        .send({ trigger: '  ', customerIds: [], reason: 'χωρίς πελάτη' }).expect(200);
      expect(upd.body.trigger).toBeNull();
      const orphans2 = await request(server()).get('/api/v1/rulesets?withoutCustomer=true&pageSize=100').set(auth()).expect(200);
      expect(orphans2.body.items.map((r: any) => r.id)).toContain(rs.body.id);
    });
  });

  describe('spotlight search', () => {
    const server = () => app.getHttpServer();

    it('finds customers and wiki articles (also by a field name inside an article) in one call', async () => {
      const byNumber = await request(server()).get('/api/v1/search?q=90000').set(auth()).expect(200);
      expect(byNumber.body.customers.map((c: any) => c.customerNumber)).toEqual(['9000001', '9000002']);
      // «needsApproval» υπάρχει μόνο στα επικολλημένα πεδία myClaim του άρθρου
      const field = await request(server()).get('/api/v1/search?q=needsApproval').set(auth()).expect(200);
      expect(field.body.articles.map((a: any) => a.title)).toContain('Πώς γράφεται ένα rule');
      expect(field.body).not.toHaveProperty('fields');
      await request(server()).get('/api/v1/search').set(auth()).expect(400);
    });
  });

  describe('lists of items without customer ("Όλα")', () => {
    const server = () => app.getHttpServer();

    it('filters rules, workflows and rulesets that belong to no customer', async () => {
      const orphanRule = await request(server()).post('/api/v1/rules').set(auth()).send({ name: 'orphanRule', code: 'function o(){}' }).expect(201);
      const orphanWf = await request(server()).post('/api/v1/workflows').set(auth()).send({ name: 'orphanWf', trigger: 'ποτέ' }).expect(201);
      const orphanRs = await request(server()).post('/api/v1/rulesets').set(auth()).send({ name: 'orphanRs' }).expect(201);

      const r = await request(server()).get('/api/v1/rules?withoutCustomer=true&pageSize=100').set(auth()).expect(200);
      expect(r.body.items.map((x: any) => x.id)).toContain(orphanRule.body.id);
      expect(r.body.items.map((x: any) => x.name)).not.toContain('validateVin');

      const w = await request(server()).get('/api/v1/workflows?withoutCustomer=true&pageSize=100').set(auth()).expect(200);
      expect(w.body.items.map((x: any) => x.id)).toContain(orphanWf.body.id);
      expect(w.body.items.map((x: any) => x.name)).not.toContain('Demo Claim Flow');

      const rs = await request(server()).get('/api/v1/rulesets?withoutCustomer=true&pageSize=100').set(auth()).expect(200);
      expect(rs.body.items.map((x: any) => x.id)).toContain(orphanRs.body.id);
      expect(rs.body.items.map((x: any) => x.name)).not.toContain('RS_Create');

      const all = await request(server()).get('/api/v1/rules?pageSize=100').set(auth()).expect(200);
      expect(all.body.items.map((x: any) => x.name)).toEqual(expect.arrayContaining(['validateVin', 'orphanRule']));
    });
  });

  describe('customer requests', () => {
    const server = () => app.getHttpServer();

    it('records the author automatically and ignores an author sent by the client', async () => {
      await request(server()).post('/api/v1/customers/9000002/requests').set(auth())
        .send({ title: 'x', author: 'someone@else.com' }).expect(400); // forbidNonWhitelisted
      const r = await request(server()).post('/api/v1/customers/9000002/requests').set(auth())
        .send({ title: 'Νέο πεδίο στο Deeplink', body: 'Ο πελάτης θέλει το πεδίο vin στο link.' }).expect(201);
      expect(r.body).toMatchObject({ title: 'Νέο πεδίο στο Deeplink', author: 'admin@example.com', workflow: null });

      const list = await request(server()).get('/api/v1/customers/9000002/requests').set(auth()).expect(200);
      expect(list.body[0].id).toBe(r.body.id); // νεότερα πρώτα
      await request(server()).get('/api/v1/customers/8888881/requests').set(auth()).expect(404); // δεν υπάρχει
    });

    it('a workflow made from a request lives only in the request — never in the Workflows lists', async () => {
      const r = await request(server()).post('/api/v1/customers/9000002/requests').set(auth())
        .send({ title: 'Ροή εκχώρησης', workflowName: 'Ροή αιτήματος εκχώρησης' }).expect(201);
      const wfId = r.body.workflow.id;
      expect(r.body.workflow).toEqual({ id: wfId, name: 'Ροή αιτήματος εκχώρησης', stepCount: 0 });

      // ανοίγει κανονικά (βήματα, διάγραμμα) και ξέρει σε ποιο αίτημα ανήκει
      const wf = await request(server()).get(`/api/v1/workflows/${wfId}`).set(auth()).expect(200);
      expect(wf.body.request).toEqual({ id: r.body.id, title: 'Ροή εκχώρησης', customer: { id: 2, customerNumber: '9000002', name: expect.any(String) } });
      expect(wf.body.customers).toEqual([]);
      await request(server()).post(`/api/v1/workflows/${wfId}/steps`).set(auth()).send({ name: 'Νέο', order: 1 }).expect(201);

      // όχι στα Workflows του πελάτη, όχι στη λίστα workflows, όχι στο «Όλα»
      const cust = await request(server()).get('/api/v1/customers/9000002').set(auth()).expect(200);
      expect(cust.body.workflows.map((w: any) => w.id)).not.toContain(wfId);
      const all = await request(server()).get('/api/v1/workflows?pageSize=100').set(auth()).expect(200);
      expect(all.body.items.map((w: any) => w.id)).not.toContain(wfId);
      const orphans = await request(server()).get('/api/v1/workflows?withoutCustomer=true&pageSize=100').set(auth()).expect(200);
      expect(orphans.body.items.map((w: any) => w.id)).not.toContain(wfId);

      // δεν «μετακομίζει» στα Workflows πελάτη
      await request(server()).patch(`/api/v1/workflows/${wfId}`).set(auth()).send({ customerIds: [2], reason: 'r' }).expect(400);

      // το ιστορικό του πελάτη δείχνει αίτημα και workflow
      const hist = await request(server()).get('/api/v1/customers/9000002/history?pageSize=100').set(auth()).expect(200);
      expect(hist.body.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ entityType: 'CustomerRequest', entityId: r.body.id, entityName: 'Ροή εκχώρησης', author: 'admin@example.com' }),
        expect.objectContaining({ entityType: 'Workflow', entityId: wfId, entityName: 'Ροή αιτήματος εκχώρησης' }),
      ]));

      // σβήνοντας το αίτημα σβήνεται και το workflow του
      await request(server()).delete(`/api/v1/customer-requests/${r.body.id}`).set(auth()).expect(200);
      await request(server()).get(`/api/v1/workflows/${wfId}`).set(auth()).expect(404);
    });

    it('adds a workflow to an existing request once; edits need a reason', async () => {
      const r = await request(server()).post('/api/v1/customers/9000001/requests').set(auth()).send({ title: 'Αλλαγή status' }).expect(201);
      await request(server()).patch(`/api/v1/customer-requests/${r.body.id}`).set(auth()).send({ body: 'λεπτομέρειες' }).expect(400);
      const upd = await request(server()).patch(`/api/v1/customer-requests/${r.body.id}`).set(auth())
        .send({ body: 'λεπτομέρειες', reason: 'συμπλήρωση' }).expect(200);
      expect(upd.body.body).toBe('λεπτομέρειες');
      expect(upd.body.author).toBe('admin@example.com'); // ο αρχικός author δεν αλλάζει

      const withWf = await request(server()).post(`/api/v1/customer-requests/${r.body.id}/workflow`).set(auth()).send({ name: 'Ροή status' }).expect(201);
      expect(withWf.body.workflow.name).toBe('Ροή status');
      await request(server()).post(`/api/v1/customer-requests/${r.body.id}/workflow`).set(auth()).send({ name: 'Δεύτερη' }).expect(409);
    });

    it('has a status (default To-do); a status-only change needs no reason and is logged', async () => {
      const r = await request(server()).post('/api/v1/customers/9000001/requests').set(auth()).send({ title: 'Status test' }).expect(201);
      expect(r.body.status).toBe('todo');
      const held = await request(server()).post('/api/v1/customers/9000001/requests').set(auth())
        .send({ title: 'Σε αναμονή', status: 'on_hold' }).expect(201);
      expect(held.body.status).toBe('on_hold');
      await request(server()).post('/api/v1/customers/9000001/requests').set(auth()).send({ title: 'x', status: 'nope' }).expect(400);

      const upd = await request(server()).patch(`/api/v1/customer-requests/${r.body.id}`).set(auth()).send({ status: 'in_progress' }).expect(200);
      expect(upd.body.status).toBe('in_progress');
      await request(server()).patch(`/api/v1/customer-requests/${r.body.id}`).set(auth()).send({ status: 'done', title: 'νέος' }).expect(400); // μαζί με άλλο πεδίο θέλει reason
      await request(server()).patch(`/api/v1/customer-requests/${r.body.id}`).set(auth()).send({}).expect(400);

      const hist = await request(server()).get('/api/v1/customers/9000001/history?pageSize=100').set(auth()).expect(200);
      expect(hist.body.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ entityType: 'CustomerRequest', entityId: r.body.id, action: 'status todo in_progress', author: 'admin@example.com' }),
      ]));
      // status + πεδία μαζί: δύο εγγραφές, η αιτιολογία στην αλλαγή πεδίων
      await request(server()).patch(`/api/v1/customer-requests/${r.body.id}`).set(auth()).send({ status: 'done', title: 'νέος', reason: 'τέλος' }).expect(200);
      const hist2 = await request(server()).get('/api/v1/customers/9000001/history?pageSize=100').set(auth()).expect(200);
      const mine = hist2.body.items.filter((e: any) => e.entityType === 'CustomerRequest' && e.entityId === r.body.id);
      expect(mine.map((e: any) => [e.action, e.reason])).toEqual(expect.arrayContaining([['status in_progress done', null], ['update', 'τέλος']]));
      // ίδιο status ξανά: καμία νέα εγγραφή
      await request(server()).patch(`/api/v1/customer-requests/${r.body.id}`).set(auth()).send({ status: 'done' }).expect(200);
      const hist3 = await request(server()).get('/api/v1/customers/9000001/history?pageSize=100').set(auth()).expect(200);
      expect(hist3.body.total).toBe(hist2.body.total);
    });
  });

  // ---------- Security ----------
  // Τελευταίο describe: το τελευταίο test εξαντλεί το όριο του login για αυτή την IP.
  describe('security', () => {
    const server = () => app.getHttpServer();

    it('login sets an HttpOnly SameSite=Lax cookie and never returns the token or the password hash', async () => {
      const res = await request(server()).post('/api/v1/auth/login')
        .send({ email: 'admin@example.com', password: 'admin123' }).expect(200);
      const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith('dp_session='))!;
      expect(raw).toMatch(/HttpOnly/i);
      expect(raw).toMatch(/SameSite=Lax/i);
      expect(raw).toMatch(/Path=\/api/i);
      expect(res.body).toEqual({ user: { id: expect.any(Number), email: 'admin@example.com', role: 'admin' } });
      expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|accessToken|password_hash/);
    });

    it('logout clears the session cookie', async () => {
      const res = await request(server()).post('/api/v1/auth/logout').set(auth()).expect(204);
      const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith('dp_session='))!;
      expect(raw).toMatch(/Expires=Thu, 01 Jan 1970/);
    });

    it('never exposes password or API key hashes', async () => {
      const usersRes = await request(server()).get('/api/v1/users').set(auth()).expect(200);
      const keysRes = await request(server()).get('/api/v1/api-keys').set(auth()).expect(200);
      const created = await request(server()).post('/api/v1/users').set(auth())
        .send({ email: 'leak-check@example.com', password: 'longenough1' }).expect(201);
      for (const body of [usersRes.body, keysRes.body, created.body]) {
        expect(JSON.stringify(body)).not.toMatch(/passwordHash|password_hash|hashedKey|hashed_key/);
      }
    });

    it('sends security headers (helmet) and hides the framework', async () => {
      const res = await request(server()).get('/api/v1/rules').set(auth()).expect(200);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
      expect(res.headers['content-security-policy']).toMatch(/default-src 'self'/);
      expect(res.headers['content-security-policy']).toMatch(/frame-ancestors 'none'/);
      expect(res.headers['x-powered-by']).toBeUndefined();
    });

    it('rejects javascript:, data: and vbscript: URLs in gitUrl', async () => {
      for (const gitUrl of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox(1)']) {
        await request(server()).post('/api/v1/customers').set(auth()).send({ customerNumber: '4444444', name: 'X', type: 'fleet', gitUrl }).expect(400);
        await request(server()).patch('/api/v1/customers/9000001').set(auth()).send({ gitUrl, reason: 'xss' }).expect(400);
      }
    });

    it('rejects oversized fields (MaxLength) and oversized bodies (413)', async () => {
      const longName = await request(server()).post('/api/v1/rules').set(auth()).send({ name: 'x'.repeat(301), code: 'x' }).expect(400);
      expect(JSON.stringify(longName.body.message)).toMatch(/name must be shorter than or equal to 300/);
      const longBody = await request(server()).post('/api/v1/wiki/articles').set(auth())
        .send({ title: 't', category: 'guide', body: 'x'.repeat(200_001) }).expect(400);
      expect(JSON.stringify(longBody.body.message)).toMatch(/body must be shorter than or equal to 200000/);
      await request(server()).post('/api/v1/wiki/articles').set(auth()).set('Content-Type', 'application/json')
        .send(JSON.stringify({ title: 't', category: 'guide', body: 'x'.repeat(1_100_000) })).expect(413);
    });

    it('blocks cross-site writes made with the session cookie (CSRF)', async () => {
      await request(server()).post('/api/v1/environments').set(auth()).set('Origin', 'https://evil.example')
        .send({ name: 'csrf' }).expect(403);
      await request(server()).post('/api/v1/environments').set(auth()).set('Sec-Fetch-Site', 'cross-site')
        .send({ name: 'csrf' }).expect(403);
      // το portal (επιτρεπόμενο origin) περνάει
      await request(server()).post('/api/v1/environments').set(auth()).set('Origin', 'http://localhost:5173')
        .send({ name: 'from-portal' }).expect(201);
    });

    it('a viewer gets 403 on every write endpoint (RBAC)', async () => {
      await request(server()).post('/api/v1/users').set(auth())
        .send({ email: 'viewer@example.com', password: 'viewer-pass-1', role: 'viewer' }).expect(201);
      const login = await request(server()).post('/api/v1/auth/login')
        .send({ email: 'viewer@example.com', password: 'viewer-pass-1' }).expect(200);
      const viewer = { Cookie: sessionCookie(login) };

      // ο viewer διαβάζει κανονικά
      await request(server()).get('/api/v1/rules').set(viewer).expect(200);

      const writes: [string, string][] = [
        ['post', '/api/v1/rules'], ['patch', '/api/v1/rules/1'], ['post', '/api/v1/rules/1/versions'],
        ['post', '/api/v1/rulesets'], ['patch', '/api/v1/rulesets/1'],
        ['post', '/api/v1/rules/1/copy'], ['post', '/api/v1/rulesets/1/copy'],
        ['post', '/api/v1/workflows'], ['patch', '/api/v1/workflows/1'], ['post', '/api/v1/workflows/1/steps'],
        ['patch', '/api/v1/workflows/1/steps/1'], ['post', '/api/v1/workflows/1/transitions'],
        ['put', '/api/v1/workflows/1/layout'], ['delete', '/api/v1/workflows/1/layout'],
        ['delete', '/api/v1/workflows/1/steps/1'],
        ['post', '/api/v1/snippets'], ['patch', '/api/v1/snippets/1'],
        ['post', '/api/v1/wiki/articles'], ['patch', '/api/v1/wiki/articles/1'], ['delete', '/api/v1/wiki/articles/1'],
        ['post', '/api/v1/action-types'],
        ['post', '/api/v1/customers'], ['patch', '/api/v1/customers/9000001'], ['delete', '/api/v1/customers/9000001'],
        ['post', '/api/v1/environments'],
        ['post', '/api/v1/customers/9000001/requests'], ['patch', '/api/v1/customer-requests/1'],
        ['delete', '/api/v1/customer-requests/1'], ['post', '/api/v1/customer-requests/1/workflow'],
        ['post', '/api/v1/users'], ['patch', '/api/v1/users/1'], ['post', '/api/v1/api-keys'], ['delete', '/api/v1/api-keys/1'],
      ];
      for (const [method, path] of writes) {
        const res = await (request(server()) as any)[method](path).set(viewer).send({});
        expect([method, path, res.status]).toEqual([method, path, 403]);
      }
      // admin-only αναγνώσεις
      await request(server()).get('/api/v1/users').set(viewer).expect(403);
      await request(server()).get('/api/v1/api-keys').set(viewer).expect(403);

      // Ο ρόλος διαβάζεται από τη βάση σε κάθε αίτημα: αλλαγή ισχύει αμέσως με το ΙΔΙΟ cookie…
      await db.execute(sql`update users set role = 'editor' where email = 'viewer@example.com'`);
      await request(server()).post('/api/v1/action-types').set(viewer).send({ name: 'Role Upgrade Check', layout: 'text' }).expect(201);
      await db.execute(sql`update users set role = 'viewer' where email = 'viewer@example.com'`);
      await request(server()).post('/api/v1/action-types').set(viewer).send({ name: 'Role Downgrade Check', layout: 'text' }).expect(403);
      // …και ένας χρήστης που διαγράφεται χάνει αμέσως την πρόσβαση.
      await db.execute(sql`delete from users where email = 'viewer@example.com'`);
      await request(server()).get('/api/v1/rules').set(viewer).expect(401);
    });

    it('an admin can change another user\'s role, but the last admin cannot be demoted', async () => {
      const created = await request(server()).post('/api/v1/users').set(auth())
        .send({ email: 'role-change@example.com', password: 'role-pass-1', role: 'viewer' }).expect(201);
      const id = created.body.id;

      const promoted = await request(server()).patch(`/api/v1/users/${id}`).set(auth()).send({ role: 'admin' }).expect(200);
      expect(promoted.body).toMatchObject({ id, email: 'role-change@example.com', role: 'admin' });
      expect(JSON.stringify(promoted.body)).not.toMatch(/passwordHash|password_hash/);

      await request(server()).patch(`/api/v1/users/${id}`).set(auth()).send({ role: 'superuser' }).expect(400);
      await request(server()).patch('/api/v1/users/999999').set(auth()).send({ role: 'editor' }).expect(404);

      // με δυο admins, ο ενας μπορει να υποβιβαστει
      await request(server()).patch(`/api/v1/users/${id}`).set(auth()).send({ role: 'editor' }).expect(200);

      // τωρα ο admin@example.com ειναι ο μονος admin: δεν μπορει να υποβιβαστει
      const all = await request(server()).get('/api/v1/users').set(auth()).expect(200);
      const adminId = all.body.find((u: { email: string }) => u.email === 'admin@example.com').id;
      const res = await request(server()).patch(`/api/v1/users/${adminId}`).set(auth()).send({ role: 'viewer' }).expect(409);
      expect(res.body.message).toBe('Cannot demote the last admin');

      // ενας editor δεν μπορει να αλλαξει ρολους (API key αντι για login, για να μη φαει το login rate limit)
      const key = await request(server()).post('/api/v1/api-keys').set(auth()).send({ name: 'role-editor', role: 'editor' }).expect(201);
      await request(server()).patch(`/api/v1/users/${id}`).set('X-API-Key', key.body.key).send({ role: 'admin' }).expect(403);
    });

    it('sales: reads everything, creates to-do requests without workflow, edits only its own', async () => {
      const key = await request(server()).post('/api/v1/api-keys').set(auth()).send({ name: 'sales-check', role: 'sales' }).expect(201);
      const sales = { 'X-API-Key': key.body.key };

      await request(server()).get('/api/v1/customers/9000001').set(sales).expect(200);
      await request(server()).get('/api/v1/rules').set(sales).expect(200);

      const r = await request(server()).post('/api/v1/customers/9000001/requests').set(sales)
        .send({ title: 'Από sales', body: 'Ο πελάτης ζητά…' }).expect(201);
      expect(r.body).toMatchObject({ status: 'todo', author: 'apikey:sales-check', workflow: null });
      await request(server()).post('/api/v1/customers/9000001/requests').set(sales).send({ title: 'x', status: 'done' }).expect(403);
      await request(server()).post('/api/v1/customers/9000001/requests').set(sales).send({ title: 'x', workflowName: 'wf' }).expect(403);

      // επεξεργαζεται το δικο του αιτημα (τιτλο/κειμενο, και status μονο αν μενει ιδιο)…
      const edited = await request(server()).patch(`/api/v1/customer-requests/${r.body.id}`).set(sales)
        .send({ title: 'Από sales (διόρθωση)', body: 'νέο', status: 'todo', reason: 'τυπογραφικό' }).expect(200);
      expect(edited.body).toMatchObject({ title: 'Από sales (διόρθωση)', body: 'νέο', status: 'todo', author: 'apikey:sales-check' });
      // …αλλα δεν αλλαζει το status
      await request(server()).patch(`/api/v1/customer-requests/${r.body.id}`).set(sales).send({ status: 'done' }).expect(403);
      // …και δεν πειραζει αιτηματα αλλων
      const other = await request(server()).post('/api/v1/customers/9000001/requests').set(auth()).send({ title: 'Από admin' }).expect(201);
      const denied = await request(server()).patch(`/api/v1/customer-requests/${other.body.id}`).set(sales)
        .send({ title: 'hack', reason: 'r' }).expect(403);
      expect(denied.body.message).toBe('Sales can only edit their own requests');
      await request(server()).patch('/api/v1/customer-requests/999999').set(sales).send({ title: 'x', reason: 'r' }).expect(404);

      // καμια αλλη εγγραφη
      await request(server()).delete(`/api/v1/customer-requests/${r.body.id}`).set(sales).expect(403);
      await request(server()).post(`/api/v1/customer-requests/${r.body.id}/workflow`).set(sales).send({ name: 'wf' }).expect(403);
      await request(server()).post('/api/v1/rules').set(sales).send({ name: 'x', code: 'x' }).expect(403);
      await request(server()).patch('/api/v1/customers/9000001').set(sales).send({ name: 'x', reason: 'r' }).expect(403);
      await request(server()).get('/api/v1/users').set(sales).expect(403);
    });

    it('an admin can delete a customer: its requests go with it, shared items stay, history keeps a delete entry', async () => {
      const cust = await request(server()).post('/api/v1/customers').set(auth()).send({ customerNumber: '7654321', name: 'To Delete', type: 'other_partner' }).expect(201);
      const other = await request(server()).get('/api/v1/customers/9000001').set(auth()).expect(200);
      const req = await request(server()).post('/api/v1/customers/7654321/requests').set(auth())
        .send({ title: 'Request of deleted customer' }).expect(201);
      const wf = await request(server()).post('/api/v1/workflows').set(auth())
        .send({ name: 'Shared WF of deleted customer', trigger: 'πάντα', customerIds: [cust.body.id, other.body.id] }).expect(201);

      await request(server()).delete('/api/v1/customers/7654321').set(auth()).send({}).expect(400); // χωρις λογο
      const key = await request(server()).post('/api/v1/api-keys').set(auth()).send({ name: 'del-editor', role: 'editor' }).expect(201);
      await request(server()).delete('/api/v1/customers/7654321').set('X-API-Key', key.body.key).send({ reason: 'x' }).expect(403);

      const res = await request(server()).delete('/api/v1/customers/7654321').set(auth()).send({ reason: 'test cleanup' }).expect(200);
      expect(res.body).toEqual({ deleted: '7654321' });
      await request(server()).get('/api/v1/customers/7654321').set(auth()).expect(404);
      await request(server()).get(`/api/v1/customer-requests/${req.body.id}`).set(auth()).expect(404);
      await request(server()).delete('/api/v1/customers/7654321').set(auth()).send({ reason: 'again' }).expect(404);
      // το κοινο workflow μενει
      await request(server()).get(`/api/v1/workflows/${wf.body.id}`).set(auth()).expect(200);

      const log = await db.execute(sql`select action, reason from change_log where entity_type = 'Customer' and action like 'delete%'`);
      expect((log.rows ?? log)).toEqual(expect.arrayContaining([{ action: 'delete "7654321 To Delete"', reason: 'test cleanup' }]));
    });

    it('production config fails fast: weak JWT_SECRET, missing or wildcard CORS_ORIGIN; Swagger off', async () => {
      const { assertSecureConfig } = await import('../src/common/security');
      const { swaggerEnabled } = await import('../src/bootstrap');
      const saved = { ...process.env };
      try {
        process.env.NODE_ENV = 'production';
        process.env.CORS_ORIGIN = 'https://portal.example.com';
        for (const secret of ['', 'change-me-to-a-long-random-string-xxxxxxxxxxxx', 'short-secret']) {
          process.env.JWT_SECRET = secret;
          expect(() => assertSecureConfig()).toThrow(/JWT_SECRET/);
        }
        process.env.JWT_SECRET = 'a'.repeat(48);
        expect(() => assertSecureConfig()).not.toThrow();
        process.env.CORS_ORIGIN = '*';
        expect(() => assertSecureConfig()).toThrow(/CORS_ORIGIN/);
        delete process.env.CORS_ORIGIN;
        expect(() => assertSecureConfig()).toThrow(/CORS_ORIGIN/);

        delete process.env.ENABLE_SWAGGER;
        expect(swaggerEnabled()).toBe(false);
        process.env.ENABLE_SWAGGER = 'true';
        expect(swaggerEnabled()).toBe(true);
      } finally {
        process.env = saved;
      }
    });

    it('rate-limits login attempts per IP (429 after 5 per minute)', async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 8; i++) {
        const res = await request(server()).post('/api/v1/auth/login').send({ email: 'admin@example.com', password: `wrong-${i}` });
        statuses.push(res.status);
      }
      expect(statuses).toContain(401);
      expect(statuses[statuses.length - 1]).toBe(429);
      // ακόμα και ο σωστός κωδικός μπλοκάρεται μέχρι να λήξει το παράθυρο
      await request(server()).post('/api/v1/auth/login').send({ email: 'admin@example.com', password: 'admin123' }).expect(429);
    });
  });
});
