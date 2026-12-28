import './setup-db';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import request from 'supertest';
import { sql } from 'drizzle-orm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { logDays, logDir, removeOldLogs } from '../src/common/access-log';
import { DB } from '../src/db/db.module';
import * as docx from './helpers/docx';
import { makeDocx } from './helpers/docx';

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

  describe('workflow markdown import / export', () => {
    const server = () => app.getHttpServer();
    const post = (path: string, body: object) => request(server()).post(`/api/v1/workflows${path}`).set(auth()).send(body);
    const get = (path: string) => request(server()).get(`/api/v1/workflows${path}`).set(auth());
    const md = (rows: string[], head = '# Workflow: Md wf\nTrigger: Νέος φάκελος\n') =>
      [head, '| Κατάσταση | Επόμενη κατάσταση | Ρόλοι |', '|---|---|---|', ...rows].join('\n');
    const BASE = md([
      '| Νέος | Σε εκτίμηση | Πραγματογνώμονας |',
      '| Νέος | Ακυρωμένος | Ασφαλιστική, Συνεργείο |',
      '| Σε εκτίμηση | Ολοκληρωμένος | |',
      '| Ολοκληρωμένος | | |',
    ]);
    // δικός του πελάτης, για να μην επηρεάζονται τα tests που μετρούν τα δεδομένα του πελάτη 1
    let customerId: number;
    beforeAll(async () => {
      customerId = (await request(server()).post('/api/v1/customers').set(auth())
        .send({ customerNumber: '8450001', name: 'Md customer', type: 'fleet' }).expect(201)).body.id;
    });
    const create = async (markdown = BASE) => (await post('/import', { markdown, customerIds: [customerId], reason: 'αρχικό' }).expect(201)).body;
    const edges = async (id: number) => {
      const g = (await get(`/${id}/graph`).expect(200)).body;
      const name = (x: number) => g.nodes.find((n: any) => n.id === x).name;
      return g.edges.map((e: any) => [name(e.source), name(e.target), e.roles]);
    };

    it('preview writes nothing; import creates steps, transitions, roles and the customer link', async () => {
      const before = (await get('?pageSize=1').expect(200)).body.total;
      const p = await post('/import/preview', { markdown: BASE }).expect(200);
      expect(p.body).toMatchObject({ errors: [], token: null, hasChanges: true });
      expect(p.body.steps.added).toEqual(['Νέος', 'Σε εκτίμηση', 'Ολοκληρωμένος', 'Ακυρωμένος']);
      expect((await get('?pageSize=1').expect(200)).body.total).toBe(before);

      const wf = await create();
      expect(wf).toMatchObject({ name: 'Md wf', trigger: 'Νέος φάκελος' });
      expect(wf.customers.map((c: any) => c.id)).toEqual([customerId]);
      expect(wf.steps.map((s: any) => s.name)).toEqual(['Νέος', 'Σε εκτίμηση', 'Ολοκληρωμένος', 'Ακυρωμένος']);
      const e = await edges(wf.id);
      expect(e).toHaveLength(3);
      expect(e).toEqual(expect.arrayContaining([
        ['Νέος', 'Σε εκτίμηση', ['Πραγματογνώμονας']],
        ['Νέος', 'Ακυρωμένος', ['Ασφαλιστική', 'Συνεργείο']],
        ['Σε εκτίμηση', 'Ολοκληρωμένος', []],
      ]));
    });

    it('update matches by name and keeps position, look, notes and rulesets; missing items stay by default', async () => {
      const wf = await create();
      const step = wf.steps[0];
      await request(server()).put(`/api/v1/workflows/${wf.id}/layout`).set(auth()).send({ positions: [{ stepId: step.id, x: 50, y: 60 }] }).expect(200);
      await request(server()).patch(`/api/v1/workflows/${wf.id}/steps/${step.id}`).set(auth())
        .send({ color: 'green', description: 'σημείωση', reason: 'r' }).expect(200);
      const rs = await request(server()).post('/api/v1/rulesets').set(auth()).send({ name: 'Md ruleset', stepIds: [step.id] }).expect(201);

      // άλλα κεφαλαία, τόνοι και κενά = ίδια κατάσταση
      const markdown = md(['| ΝΕΟΣ | σε  εκτίμηση | Συνεργείο |', '| Σε εκτίμηση | Σε αναμονή | |'], '# Workflow: Md wf 2\n');
      const p = (await post('/import/preview', { markdown, workflowId: wf.id }).expect(200)).body;
      expect(p.name).toEqual({ from: 'Md wf', to: 'Md wf 2' });
      expect(p.trigger).toBeNull(); // δεν γράφτηκε στο αρχείο -> δεν αλλάζει
      expect(p.steps.added).toEqual(['Σε αναμονή']);
      expect(p.steps.missing.map((s: any) => s.name)).toEqual(['Ολοκληρωμένος', 'Ακυρωμένος']);
      expect(p.transitions.changed).toEqual([expect.objectContaining({ before: ['Πραγματογνώμονας'], after: ['Συνεργείο'] })]);
      expect(p.transitions.missing).toHaveLength(2);

      const after = (await post('/import', { markdown, workflowId: wf.id, token: p.token, reason: 'ενημέρωση' }).expect(201)).body;
      expect(after).toMatchObject({ name: 'Md wf 2', trigger: 'Νέος φάκελος' });
      expect(after.steps).toHaveLength(5);
      expect(await edges(wf.id)).toHaveLength(4);
      const node = (await get(`/${wf.id}/graph`).expect(200)).body.nodes.find((n: any) => n.id === step.id);
      expect(node).toMatchObject({ name: 'Νέος', x: 50, y: 60, color: 'green', description: 'σημείωση' });
      expect(node.rulesets.map((r: any) => r.id)).toEqual([rs.body.id]);
      const log = await request(server()).get(`/api/v1/changelog?entityType=Workflow&entityId=${wf.id}`).set(auth()).expect(200);
      expect(log.body.items[0]).toMatchObject({ action: 'import markdown', reason: 'ενημέρωση', author: 'admin@example.com' });
    });

    it('deleteMissing removes only what is not in the file', async () => {
      const wf = await create();
      const markdown = md(['| Νέος | Σε εκτίμηση | Πραγματογνώμονας |', '| Σε εκτίμηση | | |']);
      const p = (await post('/import/preview', { markdown, workflowId: wf.id }).expect(200)).body;
      expect(p.hasChanges).toBe(false);
      await post('/import', { markdown, workflowId: wf.id, token: p.token, reason: 'r' }).expect(400); // τίποτα να αλλάξει
      const after = (await post('/import', { markdown, workflowId: wf.id, token: p.token, deleteMissing: true, reason: 'r' }).expect(201)).body;
      expect(after.steps.map((s: any) => s.id)).toEqual([wf.steps[0].id, wf.steps[1].id]);
      expect(await edges(wf.id)).toEqual([['Νέος', 'Σε εκτίμηση', ['Πραγματογνώμονας']]]);
    });

    it('export then import changes nothing, even with | and \\ in names', async () => {
      const odd = await create(md(
        [String.raw`| A \| B | C\\D | Ρόλος \| 1, x_y |`, String.raw`| C\\D | A \| B | |`],
        String.raw`# Workflow: Π \| Q` + '\n' + String.raw`Trigger: a \| b` + '\n',
      ));
      expect(odd).toMatchObject({ name: 'Π | Q', trigger: 'a | b' });
      expect(odd.steps.map((s: any) => s.name)).toEqual(['A | B', 'C\\D']);
      for (const id of [odd.id, (await create()).id, 1]) {
        const { markdown } = (await get(`/${id}/markdown`).expect(200)).body;
        const p = (await post('/import/preview', { markdown, workflowId: id }).expect(200)).body;
        expect(p).toMatchObject({
          errors: [], name: null, trigger: null, hasChanges: false,
          steps: { added: [], missing: [] }, transitions: { added: [], changed: [], missing: [] },
        });
      }
    });

    it('refuses to apply when the workflow changed after the preview', async () => {
      const wf = await create();
      const markdown = md(['| Νέος | Άλλη | |']);
      const p = (await post('/import/preview', { markdown, workflowId: wf.id }).expect(200)).body;
      await post('/import', { markdown, workflowId: wf.id, reason: 'r' }).expect(400); // χωρίς token
      await post(`/${wf.id}/transitions`, { fromStepId: wf.steps[1].id, toStepId: wf.steps[0].id }).expect(201);
      await post('/import', { markdown, workflowId: wf.id, token: p.token, reason: 'r' }).expect(409);
      expect((await get(`/${wf.id}`).expect(200)).body.steps).toHaveLength(4);
    });

    it('reports errors with line numbers and does not import', async () => {
      const errorsOf = async (markdown: string) => (await post('/import/preview', { markdown }).expect(200)).body.errors;
      // γραμμές 6-11
      const bad = md(['| | B | |', '| A | B | |', '| a | b | x |', '| A | | |', '| C | | Ρόλος |', '| A | B | C | D |']);
      expect((await errorsOf(bad)).map((e: any) => e.line).sort((a: number, b: number) => a - b)).toEqual([6, 8, 9, 10, 11]);
      await post('/import', { markdown: bad, reason: 'r' }).expect(400);
      expect(await errorsOf('# Workflow: X\nTrigger: y\n| Κατάσταση | Ρόλοι |\n|---|---|\n| A | |'))
        .toEqual([{ line: 3, message: 'Λείπει η στήλη «Επόμενη κατάσταση».' }]);
      expect(await errorsOf('# Workflow: X\nTrigger: y')).toHaveLength(1); // χωρίς πίνακα
      expect(await errorsOf(md(['| A | B | |'], ''))).toHaveLength(2); // λείπουν όνομα και trigger
      await post('/import/preview', { markdown: BASE, workflowId: 999999 }).expect(404);
    });

    it('asks for different names when the workflow has duplicate step names', async () => {
      const wf = await create();
      await post(`/${wf.id}/steps`, { name: 'ΝΕΟΣ' }).expect(201);
      const p = (await post('/import/preview', { markdown: BASE, workflowId: wf.id }).expect(200)).body;
      expect(p.errors).toHaveLength(1);
      expect(p.errors[0].message).toContain('«Νέος»');
    });

    it('roles can be set without markdown; a viewer can export but not import', async () => {
      const wf = await create();
      const [a, b] = wf.steps;
      const t = await post(`/${wf.id}/transitions`, { fromStepId: b.id, toStepId: a.id, roles: [' Συνεργείο ', 'συνεργείο'] }).expect(201);
      expect(t.body.roles).toEqual(['Συνεργείο']);
      const patch = (id: number, body: object) =>
        request(server()).patch(`/api/v1/workflows/${id}/transitions/${t.body.id}`).set(auth()).send(body);
      expect((await patch(wf.id, { roles: ['Ασφαλιστική'], reason: 'r' }).expect(200)).body.roles).toEqual(['Ασφαλιστική']);
      await patch(wf.id, { roles: ['a,b'], reason: 'r' }).expect(400);
      await patch(wf.id, { roles: [] }).expect(400); // θέλει reason
      await patch(1, { roles: [], reason: 'r' }).expect(404); // μετάβαση άλλου workflow

      const key = (await request(server()).post('/api/v1/api-keys').set(auth()).send({ name: 'md-viewer' }).expect(201)).body.key;
      await request(server()).post('/api/v1/workflows/import').set('X-API-Key', key).send({ markdown: BASE, reason: 'r' }).expect(403);
      await request(server()).get(`/api/v1/workflows/${wf.id}/markdown`).set('X-API-Key', key).expect(200);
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

    it('deletes a workflow with its steps and transitions; rulesets stay; reason required; not a request workflow', async () => {
      const cust = await request(server()).post('/api/v1/customers').set(auth()).send({ customerNumber: '7400001', name: 'Διαγραφή wf', type: 'insurance' }).expect(201);
      const wf = await request(server()).post('/api/v1/workflows').set(auth()).send({ name: 'Προς διαγραφή', trigger: 't', customerIds: [cust.body.id] }).expect(201);
      const a = await request(server()).post(`/api/v1/workflows/${wf.body.id}/steps`).set(auth()).send({ name: 'Α' }).expect(201);
      const b = await request(server()).post(`/api/v1/workflows/${wf.body.id}/steps`).set(auth()).send({ name: 'Β' }).expect(201);
      await request(server()).post(`/api/v1/workflows/${wf.body.id}/transitions`).set(auth()).send({ fromStepId: a.body.id, toStepId: b.body.id }).expect(201);
      const rs = await request(server()).post('/api/v1/rulesets').set(auth()).send({ name: 'RS διαγραφής', stepIds: [a.body.id] }).expect(201);

      await request(server()).delete(`/api/v1/workflows/${wf.body.id}`).set(auth()).send({}).expect(400);
      await request(server()).delete(`/api/v1/workflows/${wf.body.id}`).set(auth()).send({ reason: 'διπλό' }).expect(200);
      await request(server()).get(`/api/v1/workflows/${wf.body.id}`).set(auth()).expect(404);
      await request(server()).delete(`/api/v1/workflows/${wf.body.id}`).set(auth()).send({ reason: 'ξανά' }).expect(404);
      const left = await db.execute(sql`select count(*)::int as n from workflow_steps where workflow_id = ${wf.body.id}`);
      expect(left.rows[0].n).toBe(0);
      const after = await request(server()).get(`/api/v1/rulesets/${rs.body.id}`).set(auth()).expect(200);
      expect(after.body.steps).toEqual([]);
      const log = await db.execute(sql`select action, reason from change_log where entity_type = 'Workflow' and entity_id = ${wf.body.id} order by id desc limit 1`);
      expect(log.rows[0]).toMatchObject({ action: 'delete "Προς διαγραφή"', reason: 'διπλό' });

      const r = await request(server()).post('/api/v1/customers/7400001/requests').set(auth()).send({ title: 'Με workflow' }).expect(201);
      const withWf = await request(server()).post(`/api/v1/customer-requests/${r.body.id}/workflow`).set(auth()).send({ name: 'Ροή αιτήματος' }).expect(201);
      await request(server()).delete(`/api/v1/workflows/${withWf.body.workflow.id}`).set(auth()).send({ reason: 'r' }).expect(400);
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

  describe('products', () => {
    const server = () => app.getHttpServer();

    it('ships the seeded products alphabetically; the demo customer has its own', async () => {
      const list = await request(server()).get('/api/v1/products').set(auth()).expect(200);
      expect(list.body.map((p: any) => p.name)).toEqual(['AI Calculation', 'Deeplink', 'SPO', 'Youcit']);
      const c = await request(server()).get('/api/v1/customers/9000001').set(auth()).expect(200);
      expect(c.body.products.map((p: any) => p.name)).toEqual(['Deeplink', 'SPO']);
      const b = await request(server()).get('/api/v1/customers/9000002').set(auth()).expect(200);
      expect(b.body.products).toEqual([]);
    });

    it('creates products once: trims, and returns the existing one case-insensitively', async () => {
      const created = await request(server()).post('/api/v1/products').set(auth()).send({ name: '  Total   Loss ' }).expect(201);
      expect(created.body).toMatchObject({ name: 'Total Loss' });
      const again = await request(server()).post('/api/v1/products').set(auth()).send({ name: 'total loss' }).expect(201);
      expect(again.body).toEqual(created.body);
      const spo = await request(server()).post('/api/v1/products').set(auth()).send({ name: 'spo' }).expect(201);
      expect(spo.body.name).toBe('SPO');
      const list = await request(server()).get('/api/v1/products').set(auth()).expect(200);
      expect(list.body.filter((p: any) => p.name.toLowerCase() === 'total loss')).toHaveLength(1);
      // και η βάση το απαγορεύει, όχι μόνο το API
      await expect(db.execute(sql`insert into products (name) values ('TOTAL LOSS')`)).rejects.toThrow();
    });

    it('rejects empty, whitespace-only and too long names', async () => {
      for (const name of ['', '   ', '\t \n', 'x'.repeat(81)]) {
        await request(server()).post('/api/v1/products').set(auth()).send({ name }).expect(400);
      }
      await request(server()).post('/api/v1/products').set(auth()).send({}).expect(400);
    });

    it('assigns / removes products idempotently and logs each real change in the customer history', async () => {
      const list = await request(server()).get('/api/v1/products').set(auth()).expect(200);
      const youcit = list.body.find((p: any) => p.name === 'Youcit');
      const base = '/api/v1/customers/9000002/products';
      const added = await request(server()).put(`${base}/${youcit.id}`).set(auth()).expect(200);
      expect(added.body).toEqual([{ id: youcit.id, name: 'Youcit' }]);
      await request(server()).put(`${base}/${youcit.id}`).set(auth()).expect(200);
      const c = await request(server()).get('/api/v1/customers/9000002').set(auth()).expect(200);
      expect(c.body.products).toEqual([{ id: youcit.id, name: 'Youcit' }]);

      const removed = await request(server()).delete(`${base}/${youcit.id}`).set(auth()).expect(200);
      expect(removed.body).toEqual([]);
      await request(server()).delete(`${base}/${youcit.id}`).set(auth()).expect(200);

      const h = await request(server()).get('/api/v1/customers/9000002/history').set(auth()).expect(200);
      const actions = h.body.items.map((e: any) => e.action).filter((a: string) => a.startsWith('product '));
      expect(actions).toEqual(['product remove "Youcit"', 'product add "Youcit"']);

      await request(server()).put(`${base}/999999`).set(auth()).expect(404);
      await request(server()).put(`${base}/abc`).set(auth()).expect(400);
      await request(server()).put(`/api/v1/customers/123/products/${youcit.id}`).set(auth()).expect(400);
    });

    it('deleting a customer removes its assignments, not the products', async () => {
      await request(server()).post('/api/v1/customers').set(auth()).send({ customerNumber: '9000077', name: 'Products Tmp', type: 'fleet' }).expect(201);
      const list = await request(server()).get('/api/v1/products').set(auth()).expect(200);
      const spo = list.body.find((p: any) => p.name === 'SPO');
      await request(server()).put(`/api/v1/customers/9000077/products/${spo.id}`).set(auth()).expect(200);
      await request(server()).delete('/api/v1/customers/9000077').set(auth()).send({ reason: 'test' }).expect(200);
      const rows = await db.execute(sql`select count(*)::int as n from customer_products cp join customers c on c.id = cp.customer_id where c.customer_number = '9000077'`);
      expect(rows.rows[0].n).toBe(0);
      const after = await request(server()).get('/api/v1/products').set(auth()).expect(200);
      expect(after.body.map((p: any) => p.id)).toContain(spo.id);
    });
  });

  describe('customer description', () => {
    const server = () => app.getHttpServer();
    const url = '/api/v1/customers/9000002/description';
    const keyFor = async (role: string) => {
      const k = await request(server()).post('/api/v1/api-keys').set(auth()).send({ name: `desc-${role}`, role }).expect(201);
      return { 'X-API-Key': k.body.key };
    };
    const descHistory = async () => {
      const h = await request(server()).get('/api/v1/customers/9000002/history').set(auth()).expect(200);
      return h.body.items.filter((e: any) => e.action.startsWith('description ')).map((e: any) => [e.action, e.author]);
    };

    it('admin and editor save it; GET returns it; the list does not carry it', async () => {
      const before = await request(server()).get('/api/v1/customers/9000002').set(auth()).expect(200);
      expect(before.body).toMatchObject({ description: null, descriptionUpdatedAt: null, descriptionUpdatedBy: null });

      const saved = await request(server()).put(url).set(auth()).send({ description: '# Απαιτήσεις\r\n\r\n- Deeplink', baseUpdatedAt: null }).expect(200);
      expect(saved.body).toMatchObject({ description: '# Απαιτήσεις\n\n- Deeplink', descriptionUpdatedBy: 'admin@example.com' });

      const editor = await keyFor('editor');
      const edited = await request(server()).put(url).set(editor)
        .send({ description: '# Απαιτήσεις\n\n- Deeplink\n- SPO', baseUpdatedAt: saved.body.descriptionUpdatedAt }).expect(200);
      expect(edited.body.descriptionUpdatedBy).toBe('apikey:desc-editor');

      const c = await request(server()).get('/api/v1/customers/9000002').set(auth()).expect(200);
      expect(c.body.description).toBe('# Απαιτήσεις\n\n- Deeplink\n- SPO');
      expect(c.body.descriptionUpdatedAt).toBe(edited.body.descriptionUpdatedAt);

      const list = await request(server()).get('/api/v1/customers?search=9000002').set(auth()).expect(200);
      expect(list.body.items[0]).not.toHaveProperty('description');
    });

    it('logs every real change (not the text), skips no-ops and records clearing', async () => {
      const cur = await request(server()).get('/api/v1/customers/9000002').set(auth()).expect(200);
      // ίδιο κείμενο: καμία νέα εγγραφή
      await request(server()).put(url).set(auth()).send({ description: cur.body.description }).expect(200);
      expect(await descHistory()).toEqual([['description update', 'apikey:desc-editor'], ['description update', 'admin@example.com']]);

      const cleared = await request(server()).put(url).set(auth()).send({ description: '   \n ' }).expect(200);
      expect(cleared.body.description).toBeNull();
      expect((await descHistory())[0]).toEqual(['description clear', 'admin@example.com']);
    });

    it('refuses to overwrite a newer version (409) unless no base is sent', async () => {
      const a = await request(server()).put(url).set(auth()).send({ description: 'v1' }).expect(200);
      await request(server()).put(url).set(auth()).send({ description: 'v2', baseUpdatedAt: a.body.descriptionUpdatedAt }).expect(200);
      // κάποιος που είχε φορτώσει το v1
      await request(server()).put(url).set(auth()).send({ description: 'stale', baseUpdatedAt: a.body.descriptionUpdatedAt }).expect(409);
      // κάποιος που είχε φορτώσει «χωρίς περιγραφή»
      await request(server()).put(url).set(auth()).send({ description: 'stale', baseUpdatedAt: null }).expect(409);
      const c = await request(server()).get('/api/v1/customers/9000002').set(auth()).expect(200);
      expect(c.body.description).toBe('v2');
    });

    it('validates the body and is closed to viewer / sales', async () => {
      await request(server()).put(url).set(auth()).send({}).expect(400);
      await request(server()).put(url).set(auth()).send({ description: 5 }).expect(400);
      await request(server()).put(url).set(auth()).send({ description: 'x'.repeat(100_001) }).expect(400);
      await request(server()).put(url).set(auth()).send({ description: 'x', baseUpdatedAt: 'yesterday' }).expect(400);
      await request(server()).put('/api/v1/customers/123/description').set(auth()).send({ description: 'x' }).expect(400);
      for (const role of ['viewer', 'sales']) {
        const key = await keyFor(role);
        await request(server()).put(url).set(key).send({ description: 'x' }).expect(403);
        await request(server()).post('/api/v1/markdown/convert').set(key).attach('file', Buffer.from('# x'), 'a.md').expect(403);
      }
    });
  });

  describe('myClaim rules import', () => {
    const server = () => app.getHttpServer();
    const num = '7300001';
    let customerId: number;
    const http = (identifier: string, over = {}) => ({
      asynchronous: false, breakOnFailure: true, automatedStrategy: 'CallUrlStrategy',
      params: { definitions: [], values: { url: 'https://api.example.com/x?code=fake-code', http_methods: ['2'], http_header: '{"x-functions-key":"fake-key"}', requestParams: '{"vin":"1"}', responseMap: 'return r;', identifier, timeout: 30, ...over } },
    });
    const rule = (id: number, over = {}) => ({
      id, name: `MC rule ${id}`, uuid: `u-${id}`, owner_id: 5, active: true, categories: {}, networkTypes: {},
      condition: { filter: [{ operator: 'isNotNull', operands: [{ field: 'link', entity: 'FieldSet.1' }] }] },
      passed: [http('Get data')], failed: [{ automatedStrategy: 'SendMailStrategy', params: { values: { to: 'a@example.com' } } }], ...over,
    });
    const file = (rules: unknown[], over = {}) =>
      Buffer.from(JSON.stringify({ format: 'devportal-myclaim-rules', version: 3, statusDetails: [], workflows: [], statuses: [{ id: 555, name: 'Τιμολόγια' }, { id: 556, name: 'Αρχική' }], customerNumber: num, exportedAt: '2026-01-01T00:00:00Z', warnings: [], rules, ...over }));
    const preview = (buf: Buffer, n = num) =>
      request(server()).post('/api/v1/rules/myclaim-import/preview').set(auth()).field('customerNumber', n).attach('file', buf, 'x.json');
    const apply = (buf: Buffer, token: string, selected: string) =>
      request(server()).post('/api/v1/rules/myclaim-import').set(auth()).field('customerNumber', num)
        .field('token', token).field('selected', selected).field('reason', 'από myClaim').attach('file', buf, 'x.json');
    const run = async (buf: Buffer, selected: string) => apply(buf, (await preview(buf).expect(200)).body.token, selected).expect(200);
    const byMyclaimId = async (id: string) => {
      const list = await request(server()).get(`/api/v1/rules?customerId=${customerId}&pageSize=100`).set(auth()).expect(200);
      const r = list.body.items.find((x: any) => x.myclaimId === id);
      return r && (await request(server()).get(`/api/v1/rules/${r.id}`).set(auth()).expect(200)).body;
    };

    beforeAll(async () => {
      customerId = (await request(server()).post('/api/v1/customers').set(auth()).send({ name: 'MC import', customerNumber: num, type: 'insurance' }).expect(201)).body.id;
    });

    it('preview writes nothing; apply creates only the selected rules, exactly as in myClaim', async () => {
      const buf = file([rule(901), rule(902, { active: false })]);
      const p = await preview(buf).expect(200);
      expect(p.body.items.map((i: any) => [i.myclaimId, i.status, i.active, i.actionCount])).toEqual([['901', 'new', true, 2], ['902', 'new', false, 2]]);
      expect(await byMyclaimId('901')).toBeUndefined();

      expect((await apply(buf, p.body.token, '901').expect(200)).body).toEqual({ created: 1, updated: 0 });
      const r = await byMyclaimId('901');
      expect(await byMyclaimId('902')).toBeUndefined();
      expect(r).toMatchObject({ source: 'sync', name: 'MC rule 901', currentVersion: { version: 1, source: 'sync', triggerCondition: 'FieldSet.1.link\tδεν είναι κενό' } });
      expect(r.extra.myclaim).toMatchObject({ uuid: 'u-901', active: true });
      const [pass, fail] = r.currentVersion.actions;
      expect(pass).toMatchObject({ branch: 'pass', typeName: 'Call Up URL', layout: 'http', title: 'Get data', method: 'myClaim #2', request: '{"vin":"1"}', response: 'return r;' });
      expect(r.extra.myclaim.actionOptions[pass.id]).toEqual({ breakOnFailure: true, timeout: 30 });
      expect(fail).toMatchObject({ branch: 'fail', typeName: 'SendMail', layout: 'code' });
      expect(JSON.parse(fail.content)).toEqual({ to: 'a@example.com' });
      expect(pass).toMatchObject({ url: 'https://api.example.com/x?code=fake-code', headers: '{"x-functions-key":"fake-key"}' });
    });

    it('same file again changes nothing; a description written in the portal survives an update', async () => {
      expect((await preview(file([rule(901)])).expect(200)).body.items[0]).toMatchObject({ status: 'same', changes: [] });
      const r = await byMyclaimId('901');
      const actions = r.currentVersion.actions.map((a: any, i: number) => (i ? a : { ...a, description: 'Δική μου περιγραφή' }));
      await request(server()).post(`/api/v1/rules/${r.id}/versions`).set(auth())
        .send({ triggerCondition: r.currentVersion.triggerCondition, actions, reason: 'περιγραφή' }).expect(201);
      expect((await preview(file([rule(901)])).expect(200)).body.items[0].status).toBe('same');

      // νέα ενέργεια στην αρχή: η περιγραφή μένει στη σωστή ενέργεια
      const changed = file([rule(901, { name: 'MC renamed', passed: [http('Token'), http('Get data')] })]);
      const p = await preview(changed).expect(200);
      expect(p.body.items[0]).toMatchObject({ status: 'changed', ruleId: r.id });
      expect(p.body.items[0].changes).toEqual(expect.arrayContaining(['Νέα έκδοση v3', 'Όνομα: MC rule 901 → MC renamed']));
      expect((await run(changed, '901')).body).toEqual({ created: 0, updated: 1 });
      const after = await byMyclaimId('901');
      expect(after.name).toBe('MC renamed');
      expect(after.currentVersion.version).toBe(3);
      expect(after.currentVersion.actions.map((a: any) => [a.title, a.description])).toEqual([['Token', undefined], ['Get data', 'Δική μου περιγραφή'], [undefined, undefined]]);
    });

    it('the template name becomes the description, until someone writes their own in the portal', async () => {
      const save = { automatedStrategy: 'SaveTemplateFieldsStrategy', params: { values: { templateId: '9', identifier: 'Save', valueToStore: 'a = 1' } } };
      const buf = file([rule(975, { passed: [save], failed: [] })], { version: 4, conditionFields: { entities: { 'FieldSet.9': { title: 'Έντυπο', fields: {} } }, groups: {} } });
      await run(buf, '975');
      const r = await byMyclaimId('975');
      expect(r.currentVersion.actions[0]).toMatchObject({ layout: 'code', content: 'a = 1', description: 'Πρότυπο: Έντυπο (9)' });
      expect((await preview(buf).expect(200)).body.items[0].status).toBe('same');
      await request(server()).post(`/api/v1/rules/${r.id}/versions`).set(auth())
        .send({ triggerCondition: r.currentVersion.triggerCondition, actions: [{ ...r.currentVersion.actions[0], description: 'Δική μου' }], reason: 'x' }).expect(201);
      expect((await preview(buf).expect(200)).body.items[0].status).toBe('same');
    });

    it('an archived rule that comes again from myClaim is restored', async () => {
      await run(file([rule(970)]), '970');
      const r = await byMyclaimId('970');
      await request(server()).post(`/api/v1/rules/${r.id}/archive`).set(auth()).send({ reason: 'x' }).expect(201);
      const p = await preview(file([rule(970)])).expect(200);
      expect(p.body.items[0]).toMatchObject({ status: 'changed', ruleId: r.id });
      expect(p.body.items[0].changes).toEqual([expect.stringContaining('Επαναφορά')]);
      await run(file([rule(970)]), '970');
      expect((await byMyclaimId('970')).archivedAt).toBeNull();
      const log = await request(server()).get(`/api/v1/changelog?entityType=Rule&entityId=${r.id}`).set(auth()).expect(200);
      expect(log.body.items[0].action).toBe('restore');
    });

    it('409 when the data changed since the preview, and nothing is written', async () => {
      const buf = file([rule(903)]);
      const { token } = (await preview(buf).expect(200)).body;
      await apply(buf, token, '903').expect(200);
      await apply(buf, token, '903').expect(409);
      await apply(file([rule(904)]), token, '904').expect(409); // άλλο αρχείο με παλιό token
      expect(await byMyclaimId('904')).toBeUndefined();
    });

    it('«Apply Rule» becomes a link to the portal rule, also when both rules are imported together', async () => {
      const call = (id: number) => ({ automatedStrategy: 'ApplyRuleStrategy', params: { values: { rule: [id] } } });
      const buf = file([rule(960, { passed: [call(961)], failed: [] }), rule(961)]);
      const p = await preview(buf).expect(200);
      expect(p.body.items[0].notes).toEqual([expect.stringContaining('«MC rule 961»')]);
      await run(buf, '960,961');
      const [a, b] = [await byMyclaimId('960'), await byMyclaimId('961')];
      expect(a.currentVersion.actions[0]).toMatchObject({ typeName: 'Apply Rule', layout: 'rule_ref', targetRuleId: b.id, targetRuleName: 'MC rule 961' });
      expect((await preview(buf).expect(200)).body.items.map((i: any) => i.status)).toEqual(['same', 'same']);

      // το rule που καλείται υπάρχει ήδη: link από την προεπισκόπηση
      await run(file([rule(962, { passed: [call(961)], failed: [] })]), '962');
      expect((await byMyclaimId('962')).currentVersion.actions[0]).toMatchObject({ layout: 'rule_ref', targetRuleId: b.id });
      // δεν υπάρχει ούτε στο portal ούτε στο αρχείο: κείμενο με το id, όχι κενή κάρτα
      await run(file([rule(963, { passed: [call(999)], failed: [] })]), '963');
      expect((await byMyclaimId('963')).currentVersion.actions[0]).toMatchObject({ typeName: 'Apply Rule', layout: 'text', content: expect.stringContaining('myClaim rule 999') });
    });

    it('links a rule that belongs to another customer, keeping the old link', async () => {
      const other = await request(server()).post('/api/v1/customers').set(auth()).send({ name: 'MC other', customerNumber: '7300002', type: 'insurance' }).expect(201);
      await request(server()).post('/api/v1/rules').set(auth()).send({ name: 'x', myclaimId: '905', code: 'old code', customerIds: [other.body.id] }).expect(201);
      const p = await preview(file([rule(905)])).expect(200);
      expect(p.body.items[0].notes.join()).toContain('MC other');
      await run(file([rule(905)]), '905');
      const r = await byMyclaimId('905');
      expect(r.customers.map((c: any) => c.customerNumber).sort()).toEqual([num, '7300002']);
      expect(r.currentVersion).toMatchObject({ version: 2, code: 'old code' });
    });

    it('warns about a manual rule with the same name', async () => {
      await request(server()).post('/api/v1/rules').set(auth()).send({ name: 'mc rule 906', customerIds: [customerId] }).expect(201);
      expect((await preview(file([rule(906)])).expect(200)).body.items[0].notes.join()).toContain('ίδιο όνομα');
    });

    describe('rulesets', () => {
      const set = (id: number, rules: number[], over = {}) => ({
        id, rules, statuses: [555], events: [], owner_id: 5, name: `RS ${id}`, uuid: `s-${id}`, active: true, triggeredOnStatus: true, onStatusesOnly: false,
        clearTrafficLight: true, ignoreWorkflows: 'ALL', accounting: false, category: 'BASIC', billingRoles: ['REPAIRER'], networkTypes: ['DATHELLAS'],
        visibility: 'PRIVATE', periodicity: 'NONE', eventMoment: 'beforeAction', triggerType: 'EVENT', triggeringRolesType: 'ALL', asActionButton: false, ...over,
      });
      const applySets = async (buf: Buffer, selected: string, selectedRulesets: string) =>
        request(server()).post('/api/v1/rules/myclaim-import').set(auth()).field('customerNumber', num).field('token', (await preview(buf).expect(200)).body.token)
          .field('selected', selected).field('selectedRulesets', selectedRulesets).field('reason', 'από myClaim').attach('file', buf, 'x.json');
      const find = async (id: string) => {
        const row = (await db.execute(sql`select id from rulesets where myclaim_id = ${id}`)).rows[0];
        return row && (await request(server()).get(`/api/v1/rulesets/${row.id}`).set(auth()).expect(200)).body;
      };

      it('creates the ruleset with its rules in order, never without them', async () => {
        const buf = file([rule(921), rule(920)], { rulesets: [set(920, [921, 920])] }); // ίδιο id με rule: ξεχωριστοί αριθμοί
        const p = await preview(buf).expect(200);
        expect(p.body.rulesets[0]).toMatchObject({ myclaimId: '920', status: 'new', ruleCount: 2, needs: ['921', '920'] });
        expect((await applySets(buf, '921', '920')).status).toBe(400);
        expect((await applySets(buf, '', '')).status).toBe(400);
        expect(await byMyclaimId('921')).toBeUndefined();

        const res = await applySets(buf, '921,920', '920');
        expect([res.status, res.body]).toEqual([200, { created: 3, updated: 0 }]);
        const rs = await find('920');
        expect(rs).toMatchObject({
          name: 'RS 920', network: 'DAT Hellas', triggerType: 'triggered by an event', moment: 'before the action', validFor: 'me', library: 'Basic',
          workflows: 'Apply to all workflows', triggeringRoles: 'All available roles', clearTrafficLight: true, relevantForInvoicing: false,
          automatic: true, applyOnlyOnValidStatus: false, trigger: null,
        });
        expect(rs.rules.map((r: any) => r.name)).toEqual(['MC rule 921', 'MC rule 920']);
        expect(rs.customers.map((c: any) => c.customerNumber)).toEqual([num]);
        expect(rs.extra.myclaim).toMatchObject({ active: true, statuses: [{ id: '555', name: 'Τιμολόγια' }], billingRoles: ['REPAIRER'], uuid: 's-920' });
        expect((await preview(buf).expect(200)).body.rulesets[0]).toMatchObject({ status: 'same', needs: [] });
      });

      it('updates order and settings, keeping description, event and workflow steps written in the portal', async () => {
        const rs = await find('920');
        const wf = await request(server()).post('/api/v1/workflows').set(auth()).send({ name: 'MC wf', trigger: 'x', customerIds: [customerId] }).expect(201);
        const step = await request(server()).post(`/api/v1/workflows/${wf.body.id}/steps`).set(auth()).send({ name: 'Δικό μου βήμα' }).expect(201);
        await request(server()).patch(`/api/v1/rulesets/${rs.id}`).set(auth())
          .send({ description: 'δική μου', trigger: 'onUpload', stepIds: [step.body.id], reason: 'x' }).expect(200);
        expect((await preview(file([], { rulesets: [set(920, [921, 920])] })).expect(200)).body.rulesets[0].status).toBe('same');

        const buf = file([], { rulesets: [set(920, [920, 921], { eventMoment: 'somethingNew', accounting: true })] });
        expect((await preview(buf).expect(200)).body.rulesets[0].changes)
          .toEqual(['Moment: before the action → somethingNew', 'Relevant for invoicing: Όχι → Ναι', 'Rules ή σειρά τους']);
        expect((await applySets(buf, '', '920')).body).toEqual({ created: 0, updated: 1 });
        const after = await find('920');
        expect(after).toMatchObject({ id: rs.id, description: 'δική μου', trigger: 'onUpload', moment: 'somethingNew', relevantForInvoicing: true });
        expect(after.rules.map((r: any) => r.name)).toEqual(['MC rule 920', 'MC rule 921']);
        expect(after.steps.map((s: any) => s.id)).toEqual([step.body.id]);
      });

      it('links statuses to same-name steps of the customer, and unlinks only what myClaim removed', async () => {
        const wf = await request(server()).post('/api/v1/workflows').set(auth()).send({ name: 'MC flow', trigger: 'x', customerIds: [customerId] }).expect(201);
        const foreign = await request(server()).post('/api/v1/workflows').set(auth()).send({ name: 'MC foreign', trigger: 'x' }).expect(201);
        const step = async (w: number, name: string) => (await request(server()).post(`/api/v1/workflows/${w}/steps`).set(auth()).send({ name }).expect(201)).body.id;
        const [inv, first, own] = [await step(wf.body.id, 'ΤΙΜΟΛΟΓΙΑ'), await step(wf.body.id, 'Αρχική'), await step(wf.body.id, 'Άλλο')];
        await step(foreign.body.id, 'Τιμολόγια');
        const stepsOf = async () => (await find('940')).steps.map((s: any) => s.id).sort((a: number, b: number) => a - b);

        await applySets(file([], { rulesets: [set(940, [921], { statuses: [555, 777] })] }), '', '940');
        expect(await stepsOf()).toEqual([inv]);
        expect((await find('940')).extra.myclaim.statuses).toEqual([{ id: '555', name: 'Τιμολόγια' }, { id: '777', name: null }]);
        await request(server()).patch(`/api/v1/rulesets/${(await find('940')).id}`).set(auth()).send({ stepIds: [inv, own], reason: 'x' }).expect(200);

        await applySets(file([], { rulesets: [set(940, [921], { statuses: [556] })] }), '', '940');
        expect(await stepsOf()).toEqual([first, own]);
        // όχι σε όλα τα workflows: δεν μαντεύουμε σε ποια
        await applySets(file([], { rulesets: [set(941, [921], { ignoreWorkflows: 'SOME' })] }), '', '941');
        expect((await find('941')).steps).toEqual([]);
      });

      it('shows the status name in rules that change the status', async () => {
        const to = (...setStatus: number[]) => ({ automatedStrategy: 'SetStatusStrategy', params: { values: { setStatus, respectWorkflow: true } } });
        await run(file([rule(950, { passed: [to(556), to(777)], failed: [] })]), '950');
        const r = await byMyclaimId('950');
        expect(r.currentVersion.actions.map((a: any) => [a.typeName, a.layout, a.statusName]))
          .toEqual([['Change Status', 'status', 'Αρχική'], ['Change Status', 'status', 'myClaim #777']]);
        expect(r.extra.myclaim.actionOptions[r.currentVersion.actions[0].id]).toEqual({ setStatus: [556], respectWorkflow: true });
      });

      it('flags missing rules and same-name manual rulesets; myClaim ID is unique', async () => {
        const manual = await request(server()).post('/api/v1/rulesets').set(auth()).send({ name: 'rs 931', customerIds: [customerId] }).expect(201);
        const buf = file([], { rulesets: [set(930, [999999]), set(931, [921])] });
        const p = await preview(buf).expect(200);
        expect(p.body.rulesets.map((r: any) => r.status)).toEqual(['error', 'new']);
        expect(p.body.rulesets[0].notes.join()).toContain('999999');
        expect(p.body.rulesets[1].notes.join()).toContain('ίδιο όνομα');
        expect((await applySets(buf, '', '930')).status).toBe(400);
        await request(server()).patch(`/api/v1/rulesets/${manual.body.id}`).set(auth()).send({ myclaimId: '920', reason: 'x' }).expect(409);
        await request(server()).patch(`/api/v1/rulesets/${manual.body.id}`).set(auth()).send({ myclaimId: '931', reason: 'x' }).expect(200);
        expect((await preview(buf).expect(200)).body.rulesets[1]).toMatchObject({ status: 'changed', rulesetId: manual.body.id });
      });
    });

    describe('workflows', () => {
      const wnum = '7300003';
      let wcust: number;
      // Καταχωρημένο (κοινό status του myClaim, χωρίς ιδιοκτήτη) -> Τιμολόγια -> Αρχική
      const link = (workflow_id: number, status_id: number, name: string, roles: string[], over = {}) =>
        ({ transition_id: null, workflow_id, status_id, name, roles, actionButton: false, actionButtonText: null, ...over });
      const details = [
        { id: 555, name: 'Τιμολόγια', parents: [link(5521, 1, 'Καταχωρημένο', ['INSURANCE']), link(5521, 555, 'Τιμολόγια', ['EXPERT'])],
          children: [link(5521, 556, 'Αρχική', ['EXPERT', 'FLEET'], { actionButton: true, actionButtonText: 'Στείλε' }), link(5521, 555, 'Τιμολόγια', ['EXPERT'])] },
        { id: 556, name: 'Αρχική', parents: [link(5521, 555, 'Τιμολόγια', ['EXPERT', 'FLEET']), link(100, 1, 'Καταχωρημένο', ['REPAIRER'])], children: [] },
        { id: 1, name: 'Καταχωρημένο', owner_id: null, parents: [], children: [link(5521, 555, 'Τιμολόγια', ['INSURANCE']), link(100, 556, 'Αρχική', ['REPAIRER'])] },
      ];
      const wfile = (over = {}) => file([], { customerNumber: wnum, statusDetails: details, workflows: [{ id: 5521, name: 'Deeplink' }], ...over });
      const send = (path: string, buf: Buffer, fields: Record<string, string>) => {
        let req = request(server()).post(`/api/v1/rules/myclaim-import${path}`).set(auth()).field('customerNumber', wnum);
        for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
        return req.attach('file', buf, 'x.json');
      };
      const wrun = async (buf: Buffer, fields: Record<string, string>) => {
        const { selectedRulesets: _r, ...previewFields } = fields; // η προεπισκόπηση δεν δέχεται επιλογή rules/rulesets
        const p = await send('/preview', buf, previewFields).expect(200);
        return send('', buf, { selected: '', ...fields, token: p.body.token, reason: 'από myClaim' }).expect(200);
      };
      const graph = async (name: string) => {
        const list = (await request(server()).get(`/api/v1/customers/${wnum}`).set(auth()).expect(200)).body.workflows;
        const wf = list.find((w: any) => w.name === name);
        if (!wf) return undefined;
        const g = (await request(server()).get(`/api/v1/workflows/${wf.id}/graph`).set(auth()).expect(200)).body;
        const steps = (await db.execute(sql`select id, name, myclaim_id from workflow_steps where workflow_id = ${wf.id} order by "order", id`)).rows;
        return { id: wf.id, g, steps };
      };

      beforeAll(async () => {
        wcust = (await request(server()).post('/api/v1/customers').set(auth()).send({ name: 'MC wf', customerNumber: wnum, type: 'insurance' }).expect(201)).body.id;
      });

      it('builds each workflow from the statuses: steps in flow order, transitions with Greek roles, labels and loops', async () => {
        const p = await send('/preview', wfile(), {}).expect(200);
        expect(p.body.workflows.map((w: any) => [w.myclaimId, w.name, w.status, w.statusCount, w.transitionCount]))
          .toEqual([['5521', 'Deeplink', 'new', 3, 3], ['100', 'myClaim workflow 100', 'new', 2, 1]]);
        expect((await wrun(wfile(), { selectedWorkflows: '5521,100', workflowTargets: '5521:new,100:new' })).body).toEqual({ created: 2, updated: 0 });

        const d = (await graph('Deeplink'))!;
        expect(d.steps.map((s: any) => [s.name, s.myclaim_id])).toEqual([['Καταχωρημένο', '1'], ['Τιμολόγια', '555'], ['Αρχική', '556']]);
        const name = new Map(d.steps.map((s: any) => [s.id, s.name]));
        const edges = (await db.execute(sql`select t.from_step_id f, t.to_step_id t, t.roles, t.label from workflow_transitions t join workflow_steps s on s.id = t.from_step_id where s.workflow_id = ${d.id} order by t.id`)).rows;
        expect(edges.map((e: any) => [name.get(e.f), name.get(e.t), e.roles, e.label])).toEqual([
          ['Καταχωρημένο', 'Τιμολόγια', ['Ασφαλιστική'], null],
          ['Τιμολόγια', 'Τιμολόγια', ['Πραγματογνώμονας'], null],
          ['Τιμολόγια', 'Αρχική', ['Πραγματογνώμονας', 'FLEET'], 'Στείλε'],
        ]);
        expect((await send('/preview', wfile(), {}).expect(200)).body.workflows.map((w: any) => w.status)).toEqual(['same', 'same']);
      });

      it('ignores workflows and statuses of other customers that come through shared statuses', async () => {
        const shared = { id: 1, name: 'Καταχωρημένο', owner_id: null, parents: [link(100, 4243, 'Ξένο 2', ['EXPERT'])],
          children: [link(5521, 555, 'Τιμολόγια', ['INSURANCE']), link(9999, 4242, 'Ξένο status', ['EXPERT']), link(100, 4242, 'Ξένο status', ['EXPERT'])] };
        const p = await send('/preview', wfile({ statusDetails: [...details.slice(0, 2), shared] }), {}).expect(200);
        expect(p.body.workflows.map((w: any) => [w.myclaimId, w.statusCount, w.transitionCount])).toEqual([['5521', 3, 3], ['100', 2, 1]]);
      });

      it('updates an existing workflow of the customer: matches by name, keeps what exists only in the portal', async () => {
        const wf = await request(server()).post('/api/v1/workflows').set(auth()).send({ name: 'Ροή με Deeplink', trigger: 'x', customerIds: [wcust] }).expect(201);
        const step = async (name: string) => (await request(server()).post(`/api/v1/workflows/${wf.body.id}/steps`).set(auth()).send({ name }).expect(201)).body.id;
        const [inv, own] = [await step('ΤΙΜΟΛΟΓΙΑ'), await step('Δικό μου')];
        await request(server()).post(`/api/v1/workflows/${wf.body.id}/transitions`).set(auth()).send({ fromStepId: inv, toStepId: own }).expect(201);
        const buf = wfile({ workflows: [{ id: 7000, name: 'Deeplink' }], statusDetails: JSON.parse(JSON.stringify(details).replace(/5521/g, '7000')) });

        const p = await send('/preview', buf, { selectedWorkflows: '7000', workflowTargets: `7000:${wf.body.id}` }).expect(200);
        const item = p.body.workflows.find((w: any) => w.myclaimId === '7000');
        expect(item).toMatchObject({ status: 'changed', target: { id: wf.body.id }, fixed: false });
        expect(item.changes).toEqual(expect.arrayContaining(['Αντιστοίχιση statuses: Τιμολόγια', 'Νέα statuses: Καταχωρημένο, Αρχική']));
        expect(item.notes.join()).toContain('Δικό μου');
        expect(p.body.workflowChoices.map((c: any) => c.name)).toContain('Ροή με Deeplink');
        await wrun(buf, { selectedWorkflows: '7000', workflowTargets: `7000:${wf.body.id}` });

        const g = (await graph('Ροή με Deeplink'))!;
        expect(g.steps.map((s: any) => [s.id === inv ? 'same row' : s.name, s.myclaim_id]))
          .toEqual([['same row', '555'], ['Δικό μου', null], ['Καταχωρημένο', '1'], ['Αρχική', '556']]);
        expect(g.g.edges).toHaveLength(4);
        // από εδώ και πέρα πάει πάντα στο ίδιο, με τον αριθμό
        const again = (await send('/preview', buf, {}).expect(200)).body.workflows.find((w: any) => w.myclaimId === '7000');
        expect(again).toMatchObject({ status: 'same', fixed: true, target: { id: wf.body.id } });
      });

      it('links rulesets to steps by myClaim number, even if the step was renamed in the portal', async () => {
        const d = (await graph('Deeplink'))!;
        const invoices = d.steps.find((s: any) => s.myclaim_id === '555').id;
        await request(server()).patch(`/api/v1/workflows/${d.id}/steps/${invoices}`).set(auth()).send({ name: 'Invoices', reason: 'x' }).expect(200);
        const rs = { id: 960, rules: [], statuses: [555], events: [], name: 'RS wf', active: true, ignoreWorkflows: 'ALL' };
        const buf = wfile({ rulesets: [rs] });
        const p = await send('/preview', buf, {}).expect(200);
        expect(p.body.rulesets[0].notes.join()).toContain('Deeplink › Invoices');
        await wrun(buf, { selectedRulesets: '960' });
        const row = (await db.execute(sql`select step_id from ruleset_steps rs join rulesets r on r.id = rs.ruleset_id where r.myclaim_id = '960'`)).rows;
        expect(row.map((x: any) => x.step_id)).toContain(invoices);
      });

      it('INCLUDE / EXCLUDE: links only the steps of the workflows where the ruleset runs in myClaim', async () => {
        const rs = (id: number, ignoreWorkflows: string, workflow_ids: number[]) =>
          ({ id, rules: [], statuses: [556], events: [], name: `RS ${ignoreWorkflows}`, active: true, ignoreWorkflows, workflow_ids });
        const linked = async (id: string) => (await db.execute(sql`select w.myclaim_id from ruleset_steps rs join rulesets r on r.id = rs.ruleset_id
          join workflow_steps s on s.id = rs.step_id join workflows w on w.id = s.workflow_id where r.myclaim_id = ${id} order by w.myclaim_id`)).rows.map((r: any) => r.myclaim_id);
        const buf = wfile({ rulesets: [rs(961, 'INCLUDE', [100]), rs(962, 'EXCLUDE', [100]), rs(963, 'INCLUDE', [7777])] });
        const p = await send('/preview', buf, {}).expect(200);
        expect(p.body.rulesets[0].notes).toContain('Τρέχει μόνο στα workflows: myClaim workflow 100');
        expect(p.body.rulesets[2].notes.join()).toContain('Δεν έχουν εισαχθεί στο portal: myClaim workflow 7777');
        await wrun(buf, { selectedRulesets: '961,962,963' });
        // η «Αρχική» (556) είναι και στο 5521, και στο 100, και στο 7000
        expect(await linked('961')).toEqual(['100']);
        expect(await linked('962')).toEqual(['5521', '7000']);
        expect(await linked('963')).toEqual([]);
      });

      it('tells which workflows a ruleset needs to be linked (new steps with its statuses)', async () => {
        const statusDetails = JSON.parse(JSON.stringify(details).replace(/5521/g, '8100'));
        const rs = { id: 964, rules: [], statuses: [555], events: [], name: 'RS needs wf', active: true, ignoreWorkflows: 'INCLUDE', workflow_ids: [8100] };
        const buf = wfile({ statusDetails, workflows: [{ id: 8100, name: 'Νέο wf' }], rulesets: [rs] });
        const without = (await send('/preview', buf, { selectedWorkflows: '', workflowTargets: '8100:new' }).expect(200)).body;
        expect(without.rulesets[0]).toMatchObject({ myclaimId: '964', needsWorkflows: ['8100'] });
        expect(without.rulesets[0].notes.join()).not.toContain('Συνδέεται με');
        const withWf = (await send('/preview', buf, { selectedWorkflows: '8100', workflowTargets: '8100:new' }).expect(200)).body;
        expect(withWf.rulesets[0].notes.join()).toContain('Συνδέεται με: Νέο wf › Τιμολόγια');
      });

      it('rejects a target that is not a free workflow of the customer', async () => {
        const p = await send('/preview', wfile(), { selectedWorkflows: '', workflowTargets: '5521:999999' }).expect(200);
        expect(p.body.workflows.find((w: any) => w.myclaimId === '5521').status).toBe('same'); // έχει ήδη myClaim ID: ο προορισμός δεν αλλάζει
        const other = await request(server()).post('/api/v1/workflows').set(auth()).send({ name: 'Ξένο', trigger: 'x' }).expect(201);
        const q = await send('/preview', wfile({ workflows: [], statusDetails: JSON.parse(JSON.stringify(details).replace(/5521/g, '8000')) }), { selectedWorkflows: '', workflowTargets: `8000:${other.body.id}` }).expect(200);
        expect(q.body.workflows.find((w: any) => w.myclaimId === '8000').status).toBe('error');
      });
    });

    describe('environments: gold.dat.de -> test, www.dat.de -> prod', () => {
      const enum_ = '7300004';
      const call = (id: number) => ({ automatedStrategy: 'ApplyRuleStrategy', params: { values: { rule: [id] } } });
      const wf = [{ id: 556, name: 'Αρχική', parents: [{ transition_id: null, workflow_id: 100, status_id: 1, name: 'Καταχωρημένο', roles: ['REPAIRER'] }], children: [] },
        { id: 1, name: 'Καταχωρημένο', owner_id: null, parents: [], children: [{ transition_id: null, workflow_id: 100, status_id: 556, name: 'Αρχική', roles: ['REPAIRER'] }] }];
      const envFile = (host: string, name: string) => file(
        [rule(980, { name, passed: [call(981)], failed: [] }), rule(981, { name: `${name} target` })],
        { version: 5, host, customerNumber: enum_, statusDetails: wf, workflows: [{ id: 100, name: 'Προεπιλογή' }],
          rulesets: [{ id: 982, rules: [980, 981], statuses: [556], events: [], name: `${name} set`, active: true, ignoreWorkflows: 'ALL' }] },
      );
      const send = (path: string, buf: Buffer, fields: Record<string, string> = {}) => {
        let req = request(server()).post(`/api/v1/rules/myclaim-import${path}`).set(auth()).field('customerNumber', enum_);
        for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
        return req.attach('file', buf, 'x.json');
      };
      const statuses = (b: any) => [...b.items, ...b.rulesets, ...b.workflows].map((i: any) => i.status);
      const importAll = async (buf: Buffer) => {
        const { token } = (await send('/preview', buf).expect(200)).body;
        return (await send('', buf, { token, selected: '980,981', selectedRulesets: '982', selectedWorkflows: '100', reason: 'x' }).expect(200)).body;
      };
      const hub = async () => (await request(server()).get(`/api/v1/customers/${enum_}`).set(auth()).expect(200)).body;
      let env: Record<string, number>;

      beforeAll(async () => {
        await request(server()).post('/api/v1/customers').set(auth()).send({ name: 'MC env', customerNumber: enum_, type: 'insurance' }).expect(201);
        const list = (await request(server()).get('/api/v1/environments').set(auth()).expect(200)).body;
        env = Object.fromEntries(list.map((e: any) => [e.name, e.id]));
      });

      it('the same myClaim IDs live side by side, each linked only inside its own environment', async () => {
        await importAll(envFile('www.dat.de', 'P'));
        const before = await hub();
        const p = (await send('/preview', envFile('gold.dat.de', 'T')).expect(200)).body;
        expect(p.environment).toBe('test');
        expect(statuses(p)).toEqual(['new', 'new', 'new', 'new']); // ίδια ids με το prod, κι όμως νέα
        expect(await importAll(envFile('gold.dat.de', 'T'))).toEqual({ created: 4, updated: 0 });

        const after = await hub();
        const prod = <T extends { id: number }>(l: T[], old: T[]) => l.filter((x) => old.some((o) => o.id === x.id));
        for (const k of ['rules', 'rulesets', 'workflows']) {
          expect(after[k]).toHaveLength(before[k].length * 2);
          expect(prod(after[k], before[k])).toEqual(before[k]); // τίποτα του prod δεν άλλαξε
        }
        expect(after.rules.map((r: any) => [r.name, r.environmentIds])).toEqual([['P', [env.prod]], ['P target', [env.prod]], ['T', [env.test]], ['T target', [env.test]]]);
        for (const [name, id] of [['P', env.prod], ['T', env.test]] as const) {
          const rs = after.rulesets.find((r: any) => r.name === `${name} set`);
          const flow = after.workflows.find((w: any) => w.environmentId === id);
          expect(rs.environmentId).toBe(id);
          expect(rs.usedIn.map((u: any) => u.workflow.id)).toEqual([flow.id]);
          const detail = (await request(server()).get(`/api/v1/rulesets/${rs.id}`).set(auth()).expect(200)).body;
          expect(detail.rules.map((r: any) => r.name)).toEqual([name, `${name} target`]);
          const r = (await request(server()).get(`/api/v1/rules/${detail.rules[0].id}`).set(auth()).expect(200)).body;
          expect(r.currentVersion.actions[0]).toMatchObject({ layout: 'rule_ref', targetRuleId: detail.rules[1].id });
        }
        for (const [host, name] of [['www.dat.de', 'P'], ['gold.dat.de', 'T']]) {
          expect(statuses((await send('/preview', envFile(host, name)).expect(200)).body)).toEqual(['same', 'same', 'same', 'same']);
        }
      });

      it('the history of the customer is separate per environment', async () => {
        const history = async (id?: number) => (await request(server())
          .get(`/api/v1/customers/${enum_}/history?pageSize=100${id ? `&environmentId=${id}` : ''}`).set(auth()).expect(200)).body.items.filter((e: any) => e.entityType !== 'Customer');
        const [test, prod, all] = [await history(env.test), await history(env.prod), await history()];
        expect(test).toHaveLength(4);
        expect(prod).toHaveLength(4);
        expect(all).toHaveLength(8);
        expect(test.every((e: any) => e.environmentIds.join() === String(env.test))).toBe(true);
        expect(prod.every((e: any) => e.environmentIds.join() === String(env.prod))).toBe(true);
      });

      it('a preview token of one environment is not valid for the other; unknown hosts are rejected', async () => {
        const { token } = (await send('/preview', envFile('www.dat.de', 'New')).expect(200)).body;
        await send('', envFile('gold.dat.de', 'New'), { token, selected: '980', reason: 'x' }).expect(409);
        expect((await send('/preview', envFile('evil.example', 'x')).expect(400)).body.message).toContain('Άγνωστο περιβάλλον');
        await send('/preview', file([], { version: 5, customerNumber: enum_ })).expect(400); // v5 χωρίς host
      });
    });

    it('rejects wrong files, wrong customer, unusable rules and viewers', async () => {
      await preview(Buffer.from('not json')).expect(400);
      await preview(Buffer.from('{"rules":[]}')).expect(400);
      await preview(file([rule(1), rule(1)])).expect(400);
      expect((await preview(file([rule(1)], { version: 2 })).expect(400)).body.message).toContain('παλιό σελιδοδείκτη');
      await preview(file([rule(1)], { customerNumber: '7300002' })).expect(400);
      await preview(file([rule(1)]), '9999999').expect(404);
      await request(server()).post('/api/v1/rules/myclaim-import/preview').set(auth()).field('customerNumber', num).expect(400);
      const bad = file([{ id: 907, name: 'only list data' }, rule(908, { passed: [http('x', { url: `https://${'a'.repeat(3000)}` })] })]);
      const p = await preview(bad).expect(200);
      expect(p.body.items.map((i: any) => i.status)).toEqual(['error', 'error']);
      await apply(bad, p.body.token, '907').expect(400);
      const key = (await request(server()).post('/api/v1/api-keys').set(auth()).send({ name: 'mc-viewer' }).expect(201)).body.key;
      await request(server()).post('/api/v1/rules/myclaim-import/preview').set('X-API-Key', key).field('customerNumber', num).attach('file', file([]), 'x.json').expect(403);
    });
  });

  describe('markdown convert (.md / .docx)', () => {
    const server = () => app.getHttpServer();
    const convert = (buf: Buffer, name: string) => request(server()).post('/api/v1/markdown/convert').set(auth()).attach('file', buf, name);

    it('returns .md content as is (without BOM, with \\n line endings)', async () => {
      const res = await convert(Buffer.from('﻿# Τίτλος\r\n\r\nΚείμενο <b>με</b> html\r\n'), 'Σημειώσεις.md').expect(200);
      expect(res.body).toEqual({ markdown: '# Τίτλος\n\nΚείμενο <b>με</b> html\n', warnings: [] });
    });

    it('converts .docx headings, emphasis and tables to markdown', async () => {
      const buf = await makeDocx(docx.p('Απαιτήσεις', 'Heading1') + docx.bold('Σημαντικό') + docx.p('a | b')
        + docx.table([['Πεδίο', 'Τιμή'], ['VIN', '17']]));
      const res = await convert(buf, 'brief.DOCX').expect(200);
      expect(res.body.markdown).toBe('# Απαιτήσεις\n\n**Σημαντικό**\n\na | b\n\n| Πεδίο | Τιμή |\n| --- | --- |\n| VIN | 17 |\n');
      expect(res.body.warnings).toEqual([]);
    });

    it('rejects .doc (also renamed), other types, broken files and missing files with 400', async () => {
      const ole = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
      const legacy = await convert(ole, 'old.doc').expect(400);
      expect(legacy.body.message).toMatch(/\.doc/);
      await convert(ole, 'renamed.docx').expect(400);
      const exe = await convert(Buffer.from('MZ\x90\x00'), 'setup.exe').expect(400);
      expect(exe.body.message).toMatch(/\.md.*\.docx/);
      await convert(Buffer.from('hello'), 'notes.txt').expect(400);
      await convert(Buffer.from('not a zip'), 'fake.docx').expect(400);
      await convert(Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x41]), 'latin.md').expect(400); // όχι UTF-8
      await convert(Buffer.from('# a\u0000b'), 'binary.md').expect(400);
      await request(server()).post('/api/v1/markdown/convert').set(auth()).expect(400);
    });

    it('rejects files over 5MB', async () => {
      await convert(Buffer.alloc(5 * 1024 * 1024 + 1, 0x61), 'big.md').expect(413);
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
      expect(a.body.calls).toEqual([{ id: ruleB.body.id, name: 'chainB', branches: ['pass'] }, { id: 1, name: 'validateVin', branches: ['pass'] }]);
      expect(a.body.calledBy).toEqual([]);
      const b = await request(server()).get(`/api/v1/rules/${ruleB.body.id}`).set(auth()).expect(200);
      expect(b.body.calledBy).toEqual([{ id: ruleA.body.id, name: 'chainA', branches: ['pass'] }]);
      expect(b.body.calls).toEqual([]);

      // νέα έκδοση του A χωρίς τη σύνδεση → η αλυσίδα ενημερώνεται (η παλιά έκδοση δεν μετράει)
      await request(server()).post(`/api/v1/rules/${ruleA.body.id}/versions`).set(auth())
        .send({ actions: [apply(1, 'x2')], reason: 'χωρίς B' }).expect(201);
      const b2 = await request(server()).get(`/api/v1/rules/${ruleB.body.id}`).set(auth()).expect(200);
      expect(b2.body.calledBy).toEqual([]);
      const a2 = await request(server()).get(`/api/v1/rules/${ruleA.body.id}`).set(auth()).expect(200);
      expect(a2.body.calls).toEqual([{ id: 1, name: 'validateVin', branches: ['pass'] }]);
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

  describe('rule action branches (pass / fail)', () => {
    const server = () => app.getHttpServer();
    const text = (id: string, branch?: string) => ({ id, typeName: 'Note', layout: 'text', content: id, ...(branch ? { branch } : {}) });
    const ids = (actions: any[]) => actions.map((a: any) => `${a.branch}:${a.id}`);
    const newRule = async (name: string, actions?: unknown[]) =>
      (await request(server()).post('/api/v1/rules').set(auth()).send({ name, ...(actions ? { actions } : {}) }).expect(201)).body;

    it('stores pass then fail, keeping the order inside each branch; reads carry an explicit branch', async () => {
      const r = await newRule('branchOrder', [text('p1'), text('f1', 'fail'), text('p2', 'pass'), text('f2', 'fail'), text('p3')]);
      expect(ids(r.currentVersion.actions)).toEqual(['pass:p1', 'pass:p2', 'pass:p3', 'fail:f1', 'fail:f2']);

      // στη βάση: branch μόνο στα fail
      const raw = await db.execute(sql`select actions from rule_versions where rule_id = ${r.id}`);
      expect(raw.rows[0].actions.map((a: any) => a.branch ?? null)).toEqual([null, null, null, 'fail', 'fail']);

      // ίδιο περιεχόμενο με άλλη ανάμειξη των κλάδων (και με ρητό 'pass') → 409
      await request(server()).post(`/api/v1/rules/${r.id}/versions`).set(auth())
        .send({ actions: [text('f1', 'fail'), text('f2', 'fail'), text('p1', 'pass'), text('p2'), text('p3')], reason: 'ίδιο' }).expect(409);
      // αυτό που επιστρέφει το GET ξαναστέλνεται αυτούσιο → επίσης ίδιο
      await request(server()).post(`/api/v1/rules/${r.id}/versions`).set(auth())
        .send({ actions: r.currentVersion.actions, reason: 'ίδιο' }).expect(409);

      // αλλαγή σειράς μόνο στο fail → νέα έκδοση, το pass μένει ως είχε
      const v2 = await request(server()).post(`/api/v1/rules/${r.id}/versions`).set(auth())
        .send({ actions: [text('p1'), text('p2'), text('p3'), text('f2', 'fail'), text('f1', 'fail')], reason: 'σειρά fail' }).expect(201);
      expect(ids(v2.body.actions)).toEqual(['pass:p1', 'pass:p2', 'pass:p3', 'fail:f2', 'fail:f1']);
      // μετακίνηση ενέργειας από pass σε fail → νέα έκδοση
      const v3 = await request(server()).post(`/api/v1/rules/${r.id}/versions`).set(auth())
        .send({ actions: [text('p1'), text('p3'), text('f2', 'fail'), text('f1', 'fail'), text('p2', 'fail')], reason: 'p2 σε fail' }).expect(201);
      expect(ids(v3.body.actions)).toEqual(['pass:p1', 'pass:p3', 'fail:f2', 'fail:f1', 'fail:p2']);

      const versions = await request(server()).get(`/api/v1/rules/${r.id}/versions`).set(auth()).expect(200);
      expect(versions.body.map((v: any) => v.actions.every((a: any) => ['pass', 'fail'].includes(a.branch)))).toEqual([true, true, true]);
      const one = await request(server()).get(`/api/v1/rules/${r.id}/versions/1`).set(auth()).expect(200);
      expect(ids(one.body.actions)).toEqual(['pass:p1', 'pass:p2', 'pass:p3', 'fail:f1', 'fail:f2']);
    });

    it('fail-only and pass-only rules; copies keep the branches', async () => {
      const onlyFail = await newRule('onlyFail', [text('f1', 'fail'), text('f2', 'fail')]);
      expect(ids(onlyFail.currentVersion.actions)).toEqual(['fail:f1', 'fail:f2']);
      const onlyPass = await newRule('onlyPass', [text('p1')]);
      expect(ids(onlyPass.currentVersion.actions)).toEqual(['pass:p1']);

      const copy = await request(server()).post(`/api/v1/rules/${onlyFail.id}/copy`).set(auth()).send({ name: 'onlyFail copy' }).expect(201);
      expect(ids(copy.body.currentVersion.actions)).toEqual(['fail:f1', 'fail:f2']);
      const raw = await db.execute(sql`select actions from rule_versions where rule_id = ${onlyPass.id}`);
      expect(raw.rows[0].actions[0]).not.toHaveProperty('branch');
    });

    it('old versions without branch read as pass', async () => {
      const list = await request(server()).get('/api/v1/rules?search=sendToPartner').set(auth()).expect(200);
      const rule = await request(server()).get(`/api/v1/rules/${list.body.items[0].id}`).set(auth()).expect(200);
      expect(rule.body.currentVersion.actions.map((a: any) => a.branch)).toEqual(['pass', 'pass', 'pass', 'pass']);
    });

    it('actions have a description; the type is optional when there is one', async () => {
      const rule = await newRule('actionDescription', [
        { ...text('a'), description: 'Δείχνει μήνυμα' },
        { id: 'b', layout: 'text', branch: 'fail', description: 'Δεν κάνει τίποτα' },
      ]);
      const get = async () => (await request(server()).get(`/api/v1/rules/${rule.id}`).set(auth()).expect(200)).body.currentVersion;
      expect((await get()).actions).toEqual([
        { ...text('a'), branch: 'pass', description: 'Δείχνει μήνυμα' },
        { id: 'b', layout: 'text', branch: 'fail', description: 'Δεν κάνει τίποτα' },
      ]);
      const version = (actions: object[], status: number) =>
        request(server()).post(`/api/v1/rules/${rule.id}/versions`).set(auth()).send({ actions, reason: 'x' }).expect(status);
      // αλλαγή μόνο στην περιγραφή = νέα έκδοση
      await version([{ ...text('a'), description: 'Άλλη περιγραφή' }], 201);
      expect((await get()).actions[0].description).toBe('Άλλη περιγραφή');
      await version([{ id: 'c', layout: 'text' }], 400);
      await version([{ id: 'c', layout: 'text', typeName: '  ', description: ' ' }], 400);
      await version([{ id: 'c', layout: 'http', description: 'χωρίς τύπο' }], 400);
    });

    it('rejects unknown branches, in the API and in the database', async () => {
      await request(server()).post('/api/v1/rules/2/versions').set(auth()).send({ actions: [text('x', 'maybe')], reason: 'x' }).expect(400);
      const r = await newRule('branchCheck');
      await expect(db.execute(sql`insert into rule_versions (rule_id, version, actions, reason, author)
        values (${r.id}, 99, '[{"id":"x","typeName":"T","layout":"text","branch":"maybe"}]'::jsonb, 'x', 'test')`)).rejects.toThrow();
      // έγκυρες τιμές περνάνε και με απευθείας SQL
      await db.execute(sql`insert into rule_versions (rule_id, version, actions, reason, author)
        values (${r.id}, 98, '[{"id":"x","typeName":"T","layout":"text","branch":"fail"},{"id":"y","typeName":"T","layout":"text"}]'::jsonb, 'x', 'test')`);
    });

    it('Apply Rule inside fail actions is resolved and shows up in the chain with its branch', async () => {
      const target = await newRule('failTarget');
      const both = await newRule('bothTarget');
      const apply = (id: string, targetRuleId: number, branch?: string) =>
        ({ id, typeName: 'Apply Rule', layout: 'rule_ref', targetRuleId, targetRuleName: 'λάθος', ...(branch ? { branch } : {}) });
      const caller = await newRule('failCaller', [
        apply('a1', both.id), apply('a2', target.id, 'fail'), apply('a3', both.id, 'fail'),
      ]);
      // το όνομα έρχεται από τη βάση και στο fail
      expect(caller.currentVersion.actions.map((a: any) => [a.branch, a.targetRuleName]))
        .toEqual([['pass', 'bothTarget'], ['fail', 'failTarget'], ['fail', 'bothTarget']]);
      expect(caller.calls).toEqual([
        { id: both.id, name: 'bothTarget', branches: ['pass', 'fail'] },
        { id: target.id, name: 'failTarget', branches: ['fail'] },
      ]);
      const t = await request(server()).get(`/api/v1/rules/${target.id}`).set(auth()).expect(200);
      expect(t.body.calledBy).toEqual([{ id: caller.id, name: 'failCaller', branches: ['fail'] }]);
      const b = await request(server()).get(`/api/v1/rules/${both.id}`).set(auth()).expect(200);
      expect(b.body.calledBy).toEqual([{ id: caller.id, name: 'failCaller', branches: ['pass', 'fail'] }]);

      // άγνωστο rule μέσα στο fail → 400
      await request(server()).post(`/api/v1/rules/${caller.id}/versions`).set(auth())
        .send({ actions: [apply('a9', 99999, 'fail')], reason: 'x' }).expect(400);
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

  describe('ruleset myClaim settings ("Set of rules")', () => {
    const server = () => app.getHttpServer();

    it('stores the free-text myClaim fields and flags; copies them', async () => {
      const created = await request(server()).post('/api/v1/rulesets').set(auth())
        .send({ name: 'RS_Invoicing', customerIds: [2] }).expect(201);
      expect(created.body).toMatchObject({
        network: null, triggerType: null, moment: null, validFor: null, library: null, workflows: null, triggeringRoles: null,
        clearTrafficLight: false, relevantForInvoicing: false, automatic: false,
      });

      const fields = {
        network: 'DAT Hellas', triggerType: 'triggered by an event', moment: 'before the action', validFor: 'me', library: 'Basic',
        workflows: 'Apply to all workflows', triggeringRoles: 'Expert, Bodyshop', clearTrafficLight: true, relevantForInvoicing: true,
        trigger: 'Εκχώρηση συνεργάτη', automatic: true,
      };
      const upd = await request(server()).patch(`/api/v1/rulesets/${created.body.id}`).set(auth())
        .send({ ...fields, reason: 'myClaim πεδία' }).expect(200);
      expect(upd.body).toMatchObject({ name: 'RS_Invoicing', ...fields });

      // PATCH χωρίς αυτά τα πεδία δεν τα αγγίζει· κενό κείμενο → null
      const rename = await request(server()).patch(`/api/v1/rulesets/${created.body.id}`).set(auth())
        .send({ name: 'RS_Invoicing2', network: '  ', reason: 'μετονομασία' }).expect(200);
      expect(rename.body).toMatchObject({ network: null, triggerType: 'triggered by an event', relevantForInvoicing: true });

      const copy = await request(server()).post(`/api/v1/rulesets/${created.body.id}/copy`).set(auth())
        .send({ name: 'RS_Invoicing_copy' }).expect(201);
      expect(copy.body).toMatchObject({ ...fields, network: null, name: 'RS_Invoicing_copy' });

      await request(server()).patch(`/api/v1/rulesets/${created.body.id}`).set(auth())
        .send({ moment: 123, reason: 'x' }).expect(400);
    });

    it('links workflow statuses with the valid-status guard; both directions; status search per customer', async () => {
      const wf = await request(server()).post('/api/v1/workflows').set(auth())
        .send({ name: 'WS guard wf', trigger: 'πάντα', customerIds: [2] }).expect(201);
      const st = await request(server()).post(`/api/v1/workflows/${wf.body.id}/steps`).set(auth())
        .send({ name: 'Τελική με Τιμολόγια', order: 0 }).expect(201);

      // αναζήτηση statuses: του πελάτη 2 ναι, του πελάτη 1 όχι
      const c2 = await request(server()).get('/api/v1/workflow-steps?customerIds=2&search=τιμολόγια').set(auth()).expect(200);
      expect(c2.body).toContainEqual({ id: st.body.id, name: 'Τελική με Τιμολόγια', workflow: { id: wf.body.id, name: 'WS guard wf' } });
      const c1 = await request(server()).get('/api/v1/workflow-steps?customerIds=1&search=τιμολόγια').set(auth()).expect(200);
      expect(c1.body.map((x: any) => x.id)).not.toContain(st.body.id);

      const rs = await request(server()).post('/api/v1/rulesets').set(auth()).send({
        name: 'RS guard', customerIds: [2], stepIds: [st.body.id], trigger: 'onUpload', applyOnlyOnValidStatus: true,
      }).expect(201);
      expect(rs.body).toMatchObject({ trigger: 'onUpload', applyOnlyOnValidStatus: true });
      expect(rs.body.steps).toEqual([{ id: st.body.id, name: 'Τελική με Τιμολόγια', workflow: { id: wf.body.id, name: 'WS guard wf' } }]);

      // Status -> Ruleset στον γράφο, με τον φρουρό
      const graph = await request(server()).get(`/api/v1/workflows/${wf.body.id}/graph`).set(auth()).expect(200);
      const node = graph.body.nodes.find((n: any) => n.id === st.body.id);
      expect(node.rulesets).toEqual([expect.objectContaining({ id: rs.body.id, applyOnlyOnValidStatus: true })]);

      const off = await request(server()).patch(`/api/v1/rulesets/${rs.body.id}`).set(auth())
        .send({ applyOnlyOnValidStatus: false, reason: 'χωρίς φρουρό' }).expect(200);
      expect(off.body.applyOnlyOnValidStatus).toBe(false);
    });

    it('lists only the rules of the given customers (customerIds)', async () => {
      const mk = (name: string, customerIds: number[]) =>
        request(server()).post('/api/v1/rules').set(auth()).send({ name, code: '1', customerIds }).expect(201);
      const r1 = await mk('CF only c1', [1]);
      const r2 = await mk('CF only c2', [2]);
      const r3 = await mk('CF no customer', []);
      const ids = (res: any) => res.body.items.map((r: any) => r.id);

      const c2 = await request(server()).get('/api/v1/rules?pageSize=100&search=CF%20&customerIds=2').set(auth()).expect(200);
      expect(ids(c2)).toEqual([r2.body.id]);
      const both = await request(server()).get('/api/v1/rules?pageSize=100&search=CF%20&customerIds=1,2').set(auth()).expect(200);
      expect(ids(both).sort()).toEqual([r1.body.id, r2.body.id].sort());
      expect(ids(both)).not.toContain(r3.body.id);
      await request(server()).get('/api/v1/rules?customerIds=1,abc').set(auth()).expect(400);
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

    it('finds rulesets and rules with their path, ignoring accents and case', async () => {
      const post = (url: string, body: object) => request(server()).post(`/api/v1${url}`).set(auth()).send(body).expect(201);
      const search = async (q: string, customer?: string) =>
        (await request(server()).get('/api/v1/search').query({ q, customer }).set(auth()).expect(200)).body;
      const [c1, c2] = [{ customerNumber: '8450011', name: 'Αναζήτηση Α' }, { customerNumber: '8450012', name: 'Αναζήτηση Β' }];
      const a = await post('/customers', { ...c1, type: 'insurance' });
      const b = await post('/customers', { ...c2, type: 'insurance' });
      const wf = await post('/workflows', { name: 'SP wf', trigger: 'πάντα', customerIds: [a.body.id, b.body.id] });
      const step = await post(`/workflows/${wf.body.id}/steps`, { name: 'Έλεγχος Παραστατικών', order: 0 });
      const rule = await post('/rules', { name: 'SP_rule', code: 'spSecretCode', customerIds: [a.body.id] });
      const rs = await post('/rulesets', { name: 'SP_set', stepIds: [step.body.id], ruleIds: [rule.body.id] });
      const lone = await post('/rules', { name: 'SPxrule μόνο του', code: '1' });

      // από το status, με κεφαλαία χωρίς τόνους
      const byStatus = await search('ΠΑΡΑΣΤΑΤΙΚΩΝ');
      expect(byStatus.rulesets).toEqual([
        { id: rs.body.id, name: 'SP_set', path: { customer: c1, parts: ['SP wf', 'Έλεγχος Παραστατικών'] }, morePaths: 1 },
      ]);
      // ο ανοιχτός πελάτης προηγείται
      expect((await search('παραστατικων', c2.customerNumber)).rulesets[0].path.customer).toEqual(c2);

      // το _ είναι απλός χαρακτήρας, όχι μπαλαντέρ
      expect((await search('sp_rule')).rules).toEqual([
        { id: rule.body.id, name: 'SP_rule', path: { customer: c1, parts: ['SP wf', 'Έλεγχος Παραστατικών', 'SP_set'] }, morePaths: 1 },
      ]);
      expect((await search('SPxrule')).rules).toEqual([{ id: lone.body.id, name: 'SPxrule μόνο του', path: null, morePaths: 0 }]);
      expect((await search('spSecretCode')).rules).toEqual([]);
      expect((await search('ΑΝΑΖΗΤΗΣΗ α')).customers.map((c: any) => c.customerNumber)).toEqual([c1.customerNumber]);
      await request(server()).get('/api/v1/search?q=x&customer=12').set(auth()).expect(400);
    });
  });

  describe('archive ("delete") rules and rulesets', () => {
    const server = () => app.getHttpServer();
    const post = (url: string, body: object, code = 201) => request(server()).post(`/api/v1${url}`).set(auth()).send(body).expect(code);
    const get = async (url: string) => (await request(server()).get(`/api/v1${url}`).set(auth()).expect(200)).body;

    it('hides an archived rule everywhere, keeps versions and links, and restores it as it was', async () => {
      const c = (await post('/customers', { name: 'Αρχείο', customerNumber: '7500001', type: 'insurance' })).body;
      const wf = (await post('/workflows', { name: 'ΑΡ wf', trigger: 'πάντα', customerIds: [c.id] })).body;
      const step = (await post(`/workflows/${wf.id}/steps`, { name: 'ΑΡ βήμα', order: 0 })).body;
      const r2 = (await post('/rules', { name: 'ARX_target', code: 'x', customerIds: [c.id] })).body;
      const r1 = (await post('/rules', { name: 'ARX_caller', customerIds: [c.id], actions: [{ id: 'a1', typeName: 'Apply Rule', layout: 'rule_ref', targetRuleId: r2.id }] })).body;
      const rs = (await post('/rulesets', { name: 'ARX_set', customerIds: [c.id], stepIds: [step.id], ruleIds: [r2.id, r1.id] })).body;
      const art = (await post('/wiki/articles', { title: 'ARX άρθρο', category: 'guide', body: 'x', ruleIds: [r2.id] })).body;

      await post(`/rules/${r2.id}/archive`, {}, 400);
      expect((await post(`/rules/${r2.id}/archive`, { reason: 'δεν χρησιμοποιείται' }, 201)).body.archivedAt).not.toBeNull();
      await post(`/rules/${r2.id}/archive`, { reason: 'ξανά' }, 409);

      const ids = (l: any[]) => l.map((x) => x.id);
      expect(ids((await get(`/rules?customerId=${c.id}&pageSize=100`)).items)).toEqual([r1.id]);
      expect(ids((await get('/rules?archived=true&pageSize=100')).items)).toContain(r2.id);
      expect(ids((await get('/customers/7500001')).rules)).toEqual([r1.id]);
      expect(ids((await get(`/rulesets/${rs.id}`)).rules)).toEqual([r1.id]);
      const node = (await get(`/workflows/${wf.id}/graph`)).nodes.find((n: any) => n.id === step.id);
      expect(ids(node.rulesets[0].rules)).toEqual([r1.id]);
      expect((await get('/search?q=ARX_target')).rules).toEqual([]);
      expect((await get(`/wiki/articles/${art.id}`)).rules).toEqual([]);
      // η σελίδα του μένει, με τις εκδόσεις του
      expect((await get(`/rules/${r2.id}`)).currentVersion.version).toBe(1);

      // αποθήκευση ruleset / άρθρου χωρίς το αρχειοθετημένο: η θέση του μένει για την επαναφορά
      await request(server()).patch(`/api/v1/rulesets/${rs.id}`).set(auth()).send({ ruleIds: [r1.id], reason: 'x' }).expect(200);
      await request(server()).patch(`/api/v1/wiki/articles/${art.id}`).set(auth()).send({ ruleIds: [], reason: 'x' }).expect(200);

      await post(`/rules/${r1.id}/restore`, { reason: 'x' }, 409);
      await post(`/rules/${r2.id}/restore`, { reason: 'χρειάζεται τελικά' }, 201);
      expect(ids((await get(`/rules?customerId=${c.id}&pageSize=100`)).items)).toEqual([r1.id, r2.id]); // κατά όνομα
      expect(ids((await get(`/rulesets/${rs.id}`)).rules)).toEqual([r1.id, r2.id]);
      expect(ids((await get(`/wiki/articles/${art.id}`)).rules)).toEqual([r2.id]);
      const log = await get(`/changelog?entityType=Rule&entityId=${r2.id}`);
      expect(log.items.map((e: any) => [e.action, e.reason])).toEqual([['restore', 'χρειάζεται τελικά'], ['archive', 'δεν χρησιμοποιείται'], ['create', 'Αρχική καταχώρηση']]);

      // ruleset: κρύβεται από πελάτη, workflow, λίστες και από τη σελίδα του rule
      await post(`/rulesets/${rs.id}/archive`, { reason: 'παλιό' }, 201);
      expect((await get('/customers/7500001')).rulesets).toEqual([]);
      expect((await get(`/workflows/${wf.id}/graph`)).nodes.find((n: any) => n.id === step.id).rulesets).toEqual([]);
      expect(ids((await get('/rulesets?pageSize=100')).items)).not.toContain(rs.id);
      expect(ids((await get('/rulesets?archived=true&pageSize=100')).items)).toContain(rs.id);
      expect((await get(`/rules/${r1.id}`)).rulesets).toEqual([]);
      expect((await get('/search?q=ARX_set')).rulesets).toEqual([]);
      await post(`/rulesets/${rs.id}/restore`, { reason: 'x' }, 201);
      expect(ids((await get('/customers/7500001')).rulesets)).toEqual([rs.id]);
      expect((await get(`/rulesets/${rs.id}`)).steps.map((s: any) => s.id)).toEqual([step.id]);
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

  describe('translations', () => {
    const url = '/api/v1/translations';
    const server = () => app.getHttpServer();
    const put = (body: object) => request(server()).put(url).set(auth()).send(body);
    const log = async () => (await request(server()).get('/api/v1/changelog?entityType=Translation').set(auth()).expect(200)).body.items;

    it('saves, updates and removes a translation, and logs each change', async () => {
      await put({ lang: 'it', key: '{n} βήματα', text: ' {n} passaggi ' }).expect(200, { lang: 'it', key: '{n} βήματα', text: '{n} passaggi' });
      await put({ lang: 'it', key: '{n} βήματα', text: '{n} passi' }).expect(200);
      await put({ lang: 'it', key: '{n} βήματα', text: '{n} passi' }).expect(200); // ίδιο: χωρίς νέα εγγραφή
      await put({ lang: 'de', key: '{n} βήματα', text: '{n} Schritte' }).expect(200);
      expect((await request(server()).get(url).set(auth()).expect(200)).body).toEqual([
        { lang: 'de', key: '{n} βήματα', text: '{n} Schritte' },
        { lang: 'it', key: '{n} βήματα', text: '{n} passi' },
      ]);

      const one = () => request(server()).delete(url).query({ lang: 'it', key: '{n} βήματα' }).set(auth());
      await one().expect(204);
      await one().expect(404);
      expect((await request(server()).get(url).set(auth()).expect(200)).body).toHaveLength(1);

      const items = await log();
      expect(items.map((i: any) => i.action)).toEqual(['delete', 'create', 'update', 'create']);
      expect(items[2]).toMatchObject({ author: 'admin@example.com', reason: 'it · «{n} βήματα»: «{n} passaggi» → «{n} passi»' });
    });

    it('requires the same {placeholders}, a known language and some text', async () => {
      const before = (await log()).length;
      for (const body of [
        { lang: 'it', key: '{n} βήματα', text: 'passaggi' },
        { lang: 'it', key: '{n} βήματα', text: '{n} di {m}' },
        { lang: 'it', key: 'Βήμα', text: '{n} passo' },
        { lang: 'el', key: 'Βήμα', text: 'x' },
        { lang: 'it', key: 'Βήμα', text: '   ' },
        { lang: 'it', key: '', text: 'x' },
        { lang: 'it', key: 'Βήμα', text: 'a\u0000b' },
        { lang: 'it', key: 'Βήμα', text: 'x'.repeat(1001) },
      ]) await put(body).expect(400);
      expect((await log()).length).toBe(before);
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
        ['delete', '/api/v1/workflows/1/steps/1'], ['delete', '/api/v1/workflows/1'],
        ['post', '/api/v1/rules/1/archive'], ['post', '/api/v1/rules/1/restore'], ['post', '/api/v1/rulesets/1/archive'], ['post', '/api/v1/rulesets/1/restore'],
        ['post', '/api/v1/snippets'], ['patch', '/api/v1/snippets/1'],
        ['post', '/api/v1/wiki/articles'], ['patch', '/api/v1/wiki/articles/1'], ['delete', '/api/v1/wiki/articles/1'],
        ['post', '/api/v1/action-types'],
        ['post', '/api/v1/products'], ['put', '/api/v1/customers/9000001/products/1'], ['delete', '/api/v1/customers/9000001/products/1'],
        ['put', '/api/v1/customers/9000001/description'], ['post', '/api/v1/markdown/convert'],
        ['post', '/api/v1/customers'], ['patch', '/api/v1/customers/9000001'], ['delete', '/api/v1/customers/9000001'],
        ['post', '/api/v1/environments'],
        ['put', '/api/v1/translations'], ['delete', '/api/v1/translations?lang=it&key=x'],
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

    it('logins, users and API keys are in the changelog, for admins only and without secrets', async () => {
      const list = async (type: string, headers: Record<string, string> = auth()) =>
        (await request(server()).get(`/api/v1/changelog?entityType=${type}&pageSize=100`).set(headers).expect(200)).body;
      const created = await request(server()).post('/api/v1/users').set(auth()).send({ email: 'audit@example.com', password: 'audit-pass-1' }).expect(201);
      await request(server()).patch(`/api/v1/users/${created.body.id}`).set(auth()).send({ role: 'editor' }).expect(200);
      await request(server()).patch(`/api/v1/users/${created.body.id}`).set(auth()).send({ role: 'editor' }).expect(200); // ίδιος ρόλος: καμία εγγραφή
      const key = (await request(server()).post('/api/v1/api-keys').set(auth()).send({ name: 'audit-key', role: 'editor' }).expect(201)).body;

      const users = await list('User');
      expect(users.items.filter((e: any) => e.entityId === created.body.id).map((e: any) => [e.action, e.author])).toEqual([
        ['role "audit@example.com": viewer → editor', 'admin@example.com'], ['create "audit@example.com" (viewer)', 'admin@example.com'],
      ]);
      // από τα logins των προηγούμενων tests
      const all = users.items.map((e: any) => `${e.action}|${e.author}`);
      expect(all).toContain('login|admin@example.com');
      expect(all).toContain('login failed "admin@example.com"|anonymous');

      // ένας editor δεν τα βλέπει, ούτε με φίλτρο ούτε χωρίς
      const editor = { 'X-API-Key': key.key };
      expect(await list('User', editor)).toMatchObject({ items: [], total: 0 });
      const everything = (await request(server()).get('/api/v1/changelog?pageSize=100').set(editor).expect(200)).body.items;
      expect(everything.length).toBeGreaterThan(0);
      expect(everything.filter((e: any) => ['User', 'ApiKey'].includes(e.entityType))).toEqual([]);

      await request(server()).delete(`/api/v1/api-keys/${key.id}`).set(auth()).expect(200);
      await request(server()).delete(`/api/v1/api-keys/${key.id}`).set(auth()).expect(200); // δεν υπάρχει πια: καμία εγγραφή
      const keys = await list('ApiKey');
      expect(keys.items.filter((e: any) => e.entityId === key.id).map((e: any) => e.action)).toEqual(['delete "audit-key"', 'create "audit-key" (editor)']);
      expect(JSON.stringify([users, keys])).not.toMatch(/audit-pass-1|admin123|dp_[0-9a-f]{8}/);
    });

    it('writes one access log line per request, without query, body, cookies or keys', async () => {
      const key = (await request(server()).post('/api/v1/api-keys').set(auth()).send({ name: 'log\nfake line' }).expect(201)).body.key;
      await request(server()).get('/api/v1/rules?search=SECRET-QUERY').set(auth()).expect(200);
      await request(server()).get('/api/v1/customers').set('X-API-Key', key).expect(200);
      await request(server()).get('/api/v1/log-check-anon').expect(404);

      const read = () => fs.readdirSync(logDir()).map((f) => fs.readFileSync(path.join(logDir(), f), 'utf8')).join('');
      for (let i = 0; i < 50 && !read().includes('log-check-anon'); i++) await new Promise((r) => setTimeout(r, 50));
      const lines = read().trim().split('\n');
      const at = '\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d:\\d\\d';
      for (const line of lines) expect(line).toMatch(new RegExp(`^${at} [A-Z]+ /\\S* (\\d{3}|aborted) \\d+ms \\S.*$`));
      expect(lines.some((l) => / GET \/api\/v1\/rules 200 \d+ms admin@example\.com$/.test(l))).toBe(true);
      expect(lines.some((l) => l.endsWith('ms apikey:log fake line'))).toBe(true); // η αλλαγή γραμμής έγινε κενό
      expect(lines.some((l) => / POST \/api\/v1\/auth\/login 401 \d+ms -$/.test(l))).toBe(true);
      expect(lines.some((l) => / GET \/api\/v1\/log-check-anon 404 \d+ms -$/.test(l))).toBe(true);
      expect(read()).not.toContain('SECRET-QUERY');
      expect(read()).not.toContain('admin123');
      expect(read()).not.toContain(key);
      expect(read()).not.toContain(cookie.split('=')[1]);
    });

    it('keeps access logs for the set number of days and touches no other file', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-portal-old-logs-'));
      try {
        for (const f of ['access-2026-01-01.log', 'access-2026-01-17.log', 'access-2026-01-18.log', 'access-2026-01-31.log', 'other.log', 'access-2026-01-01.log.bak'])
          fs.writeFileSync(path.join(dir, f), 'x');
        removeOldLogs(dir, 14, new Date(2026, 0, 31, 10));
        expect(fs.readdirSync(dir).sort()).toEqual(['access-2026-01-01.log.bak', 'access-2026-01-18.log', 'access-2026-01-31.log', 'other.log']);
        const saved = process.env.LOG_DAYS;
        for (const [value, days] of [['30', 30], ['0', 14], ['-1', 14], ['abc', 14]] as const) {
          process.env.LOG_DAYS = value;
          expect(logDays()).toBe(days);
        }
        if (saved === undefined) delete process.env.LOG_DAYS; else process.env.LOG_DAYS = saved;
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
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
