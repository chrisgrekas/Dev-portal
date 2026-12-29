// Ο σελιδοδείκτης «Εξαγωγή από myClaim»: τρέχει μέσα στη σελίδα του myClaim, με τη συνεδρία που έχει ήδη ανοίξει ο χρήστης.

/**
 * Μόνο διαβάζει (ListRules, GetRule, ListRuleSets, GetRuleSet, ListCustomStatuses, GetStatus, ConditionFields, GetListSourceOptions, EMAIL_TEMPLATE) και κατεβάζει ένα αρχείο·
 * δεν στέλνει τίποτα πουθενά.
 * Οι κλήσεις γίνονται με το jQuery της ίδιας της σελίδας: ό,τι headers βάζει εκείνη, μπαίνουν μόνα τους,
 * οπότε ο κώδικας δεν διαβάζει και δεν κρατά κανένα token ή cookie.
 *
 * Τα rules γράφονται στο αρχείο όπως είναι, μαζί με όσους κωδικούς/κλειδιά έχουν μέσα (εσωτερική χρήση).
 *
 * ΠΡΟΣΟΧΗ: γίνεται κείμενο με toString(), άρα δεν μπορεί να χρησιμοποιεί τίποτα έξω από τη συνάρτηση.
 */
async function exportRules() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const w = window as any;
  // www.dat.de = παραγωγή, gold.dat.de = δοκιμαστικό: το portal τα κρατά χωριστά, με βάση το host του αρχείου
  if (!['www.dat.de', 'gold.dat.de'].includes(location.hostname) || !location.pathname.startsWith('/myClaim/')) {
    alert('Άνοιξε πρώτα τη λίστα με τα rules στο myClaim και ξαναπάτησε τον σελιδοδείκτη.');
    return;
  }
  const ajax = w.jQuery?.ajax;
  if (!ajax) {
    alert('Η εξαγωγή δεν δουλεύει σε αυτή τη σελίδα (δεν βρέθηκε το jQuery). Δεν κατέβηκε τίποτα.');
    return;
  }
  if (w.__devPortalExport) return; // τρέχει ήδη
  const customerNumber = (prompt('Αριθμός πελάτη στο Dev Portal (7 ψηφία):') ?? '').trim();
  if (!customerNumber) return;
  if (!/^\d{7}$/.test(customerNumber)) {
    alert('Ο αριθμός πελάτη έχει ακριβώς 7 ψηφία.');
    return;
  }

  w.__devPortalExport = true;
  const box = document.createElement('div');
  box.style.cssText =
    'position:fixed;top:16px;right:16px;z-index:2147483647;padding:12px 16px;border-radius:10px;background:#1c1c1e;color:#fff;font:14px sans-serif;box-shadow:0 4px 20px rgba(0,0,0,.3)';
  box.textContent = 'Εξαγωγή…';
  document.body.appendChild(box);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = (url: string, body?: unknown): Promise<any> =>
    new Promise((resolve, reject) =>
      ajax({
        url,
        method: body ? 'POST' : 'GET',
        data: body ? JSON.stringify(body) : undefined,
        contentType: 'application/json',
        dataType: 'json',
        cache: false,
        timeout: 30000,
        success: resolve,
        error: (x: { status: number }, kind: string) => reject(new Error(x.status && x.status !== 200 ? `HTTP ${x.status}` : kind)),
      }),
    );
  const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

  try {
    const warnings: string[] = [];
    // id -> όνομα για κάθε εγγραφή μιας λίστας του myClaim
    // ιδιοκτήτης (owner_id) κάθε εγγραφής των λιστών, ανά λίστα
    const ownerOf = new Map<string, string>();
    const pages = async (path: string, columns: string[], filter: unknown, found: Map<string, string>) => {
      // ίδιες παράμετροι με αυτές που στέλνει η σελίδα του myClaim σε κάθε λίστα
      const rulesList = path.startsWith('rules/');
      const query = `${rulesList ? 'sortColumns[]=name&' : ''}${columns.map((c) => `searchIn[]=${c}`).join('&')}&initialLoad=${rulesList}&recount=true`;
      for (let offset = 0; offset < 1000; ) {
        const data = (await call(`/myClaim/json/${path}?count=50&offset=${offset}&${query}`, { filter }))?.data;
        if (!data || typeof data.total !== 'number') throw new Error('άγνωστη απάντηση από τη λίστα');
        const rows = Array.isArray(data.list) ? data.list : [];
        for (const r of rows) {
          found.set(String(r.id), String(r.name));
          ownerOf.set(`${path}:${r.id}`, String(r.owner_id ?? ''));
        }
        offset += rows.length;
        if (offset >= data.total) return;
        if (!rows.length) throw new Error('η λίστα σταμάτησε πριν το τέλος');
      }
      throw new Error('πάνω από 1000 εγγραφές');
    };
    const list = (kind: 'Rule' | 'RuleSet', active: boolean, found: Map<string, string>) =>
      pages(
        `rules/List${kind}s`,
        kind === 'Rule' ? ['name', 'categories', 'networkTypes', 'active'] : ['name', 'countRules', 'category', 'networkTypes', 'ignoreWorkflows', 'active'],
        { active: { value: [{ label: active ? 'Ναι' : 'Όχι', value: String(active) }], label: 'Ενεργό', filterType: 'BooleanFilterElement' } },
        found,
      );
    const read = async (kind: 'Rule' | 'RuleSet') => {
      const label = kind === 'Rule' ? 'rules' : 'rulesets';
      const found = new Map<string, string>();
      await list(kind, true, found);
      try {
        await list(kind, false, found);
      } catch (e) {
        warnings.push(`Τα ανενεργά ${label} δεν διαβάστηκαν όλα (${message(e)}).`);
      }
      const out: unknown[] = [];
      let n = 0;
      let failedInRow = 0;
      for (const [id, name] of found) {
        box.textContent = `Εξαγωγή ${label}… ${++n} / ${found.size}`;
        try {
          const url = kind === 'Rule' ? 'GetRule?ruleId=' : 'GetRuleSet?ruleSetId=';
          const data = (await call(`/myClaim/json/rules/${url}${encodeURIComponent(id)}`))?.data;
          const item = kind === 'Rule' ? data?.rule : data; // το GetRuleSet δίνει το ruleset κατευθείαν στο data
          if (!item || String(item.id) !== id) throw new Error('άγνωστη απάντηση');
          out.push(item);
          failedInRow = 0;
        } catch (e) {
          warnings.push(`Δεν διαβάστηκε το «${name}» (${id}): ${message(e)}`);
          if (++failedInRow === 3) throw new Error(`τρία ${label} στη σειρά απέτυχαν, ${message(e)}`);
        }
        await new Promise((r) => setTimeout(r, 150)); // ένα ένα και με ανάσα, για να μη φορτώνουμε το myClaim
      }
      return out;
    };

    const rules = await read('Rule');
    if (!rules.length) throw new Error('δεν διαβάστηκε κανένα rule');
    let rulesets: unknown[] = [];
    try {
      rulesets = await read('RuleSet');
    } catch (e) {
      warnings.push(`Τα rulesets δεν διαβάστηκαν (${message(e)}). Το αρχείο έχει μόνο rules.`);
    }

    // Ονόματα πεδίων για τις συνθήκες (π.χ. Claim.status -> «Εντολή εργασίας › Κατάσταση») και ονόματα προτύπων,
    // όπως τα δείχνει ο editor συνθηκών του myClaim. Μπαίνουν μόνο όσα χρησιμοποιούν τα rules.
    // Αν αποτύχει, η εξαγωγή συνεχίζει: οι συνθήκες απλώς δείχνουν τους κωδικούς.
    let conditionFields: unknown = null;
    try {
      const entitiesUsed = new Map<string, Set<string>>();
      const sourcesUsed = new Map<string, Set<string>>();
      const use = (m: Map<string, Set<string>>, key: string, field?: string) => {
        const set = m.get(key) ?? m.set(key, new Set()).get(key)!;
        if (field) set.add(field);
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const walk = (n: any, source: string | null, groups: Map<string, string>) => {
        if (!n || typeof n !== 'object') return;
        if (Array.isArray(n.operands)) return n.operands.forEach((o: unknown) => walk(o, source, groups));
        if (typeof n.field !== 'string') return;
        if (typeof n.entity === 'string') use(entitiesUsed, n.entity, n.field);
        else if (typeof n.group === 'string' && groups.has(n.group)) use(sourcesUsed, groups.get(n.group)!, n.field);
        else if (source) use(sourcesUsed, source, n.field);
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for (const r of rules as any[]) {
        const c = r?.condition;
        const groups = new Map<string, string>();
        for (const g of Array.isArray(c?.groups) ? c.groups : []) {
          if (typeof g?.name !== 'string' || typeof g?.source !== 'string') continue;
          groups.set(g.name, g.source);
          use(sourcesUsed, g.source);
          for (const f of Array.isArray(g.filter) ? g.filter : []) walk(f, g.source, groups);
        }
        for (const f of Array.isArray(c?.filter) ? c.filter : []) walk(f, null, groups);
        for (const a of [...(r?.passed ?? []), ...(r?.failed ?? [])]) {
          for (const d of Array.isArray(a?.params?.definitions) ? a.params.definitions : []) {
            const id = String(a.params.values?.[d?.key] ?? '');
            if (d?.paramType === 'TEMPLATE' && /^\d+$/.test(id)) use(entitiesUsed, `FieldSet.${id}`);
          }
        }
      }
      const base = '/myClaim/json/helper/ConditionFields?conditionFieldsType=SQL_PROVIDER';
      box.textContent = 'Εξαγωγή ονομάτων πεδίων…';
      const all = (await call(base))?.data;
      if (!all || typeof all.entities !== 'object') throw new Error('άγνωστη απάντηση');
      const entities = { ...all.entities };
      // τα πεδία κάθε προτύπου έρχονται μόνο με δική του κλήση
      for (const key of entitiesUsed.keys()) {
        const id = /^FieldSet\.(\d+)$/.exec(key)?.[1];
        if (!id) continue;
        try {
          const t = (await call(`${base}&templateId=${encodeURIComponent(id)}`))?.data?.entities?.[key];
          if (t) entities[key] = t;
        } catch (e) {
          warnings.push(`Δεν διαβάστηκαν τα πεδία του προτύπου ${id}: ${message(e)}`);
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      // μόνο τίτλοι και λίστες τιμών, μόνο για όσα πεδία χρησιμοποιούνται
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const pick = (defs: any, used: Map<string, Set<string>>) =>
        Object.fromEntries(
          [...used].filter(([k]) => defs?.[k]?.title).map(([k, fields]) => {
            const d = defs[k];
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const only = (src: any) => Object.fromEntries([...fields].filter((f) => src?.[f]?.title).map((f) => [f, { title: src[f].title, list: src[f].list }]));
            return [k, { title: d.title, fields: only(d.fields), aggregated: only(d.aggregated) }];
          }),
        );
      conditionFields = { entities: pick(entities, entitiesUsed), groups: pick(all.groups, sourcesUsed) };
    } catch (e) {
      warnings.push(`Τα ονόματα των πεδίων δεν διαβάστηκαν (${message(e)}). Οι συνθήκες θα δείχνουν τους κωδικούς των πεδίων.`);
    }

    // Ονόματα για τις παραμέτρους ενεργειών που διαλέγονται από λίστα του myClaim (π.χ. χαρακτηριστικό 2203 -> όνομα)
    // και για τα πρότυπα email. Η λίστα έχει το ίδιο όνομα με την παράμετρο· τα πρότυπα email έχουν δική τους κλήση. Μπαίνουν μόνο οι τιμές που χρησιμοποιούν τα rules.
    // Αν αποτύχει μια λίστα, η εξαγωγή συνεχίζει: οι ενέργειες απλώς δείχνουν τους κωδικούς.
    const listOptions: Record<string, Record<string, string>> = {};
    const optionsUsed = new Map<string, Set<string>>();
    const emailKeys = new Set<string>();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const r of rules as any[]) {
      for (const a of [...(r?.passed ?? []), ...(r?.failed ?? [])]) {
        const defs = a?.params?.definitions;
        for (const d of Array.isArray(defs) ? defs : []) {
          const email = d?.paramType === 'LIST_CONFIG_RESOURCE' && d.configResourceType === 'EMAIL_TEMPLATE';
          if ((d?.paramType !== 'LIST_SOURCE_TYPE' && !email) || typeof d.key !== 'string') continue;
          if (email) emailKeys.add(d.key);
          const v = a.params.values?.[d.key];
          for (const x of Array.isArray(v) ? v : [v]) {
            if (typeof x !== 'string' && typeof x !== 'number') continue;
            (optionsUsed.get(d.key) ?? optionsUsed.set(d.key, new Set()).get(d.key)!).add(String(x));
          }
        }
      }
    }
    // κάθε πελάτης έχει το δίκτυό του (π.χ. DATHELLAS, GROUPAMA)
    const networks = new Set<string>([...rules, ...rulesets].flatMap((r) => (r as { networkTypes?: string[] }).networkTypes ?? []));
    if (!networks.size) networks.add('DATHELLAS');
    for (const [key, used] of optionsUsed) {
      box.textContent = 'Εξαγωγή ονομάτων παραμέτρων…';
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const rows: any[] = [];
        const has = () => rows.some((o) => used.has(String(emailKeys.has(key) ? o?.id : o?.value)));
        // το DATHELLAS μόνο αν το δίκτυο του πελάτη δεν έχει δική του λίστα
        for (const n of new Set([...networks, 'DATHELLAS'])) {
          if (!networks.has(n) && has()) break;
          const answer = emailKeys.has(key)
            ? await call(`/myClaim/restApi/v1/configResources/EMAIL_TEMPLATE?networkTypes=${encodeURIComponent(n)}`)
            : await call(`/myClaim/json/core/GetListSourceOptions?sourceName=${encodeURIComponent(key)}`, { networkType: n });
          const part = Array.isArray(answer) ? answer : answer?.data; // το restApi δίνει κατευθείαν τη λίστα
          if (!Array.isArray(part)) throw new Error('άγνωστη απάντηση');
          rows.push(...part);
        }
        const options = emailKeys.has(key) ? rows.map((o) => ({ value: o?.id, label: o?.name })) : rows;
        const found = options.filter((o) => used.has(String(o?.value)) && typeof o.label === 'string' && o.label);
        if (!found.length) throw new Error('η λίστα δεν έχει τις τιμές των rules');
        listOptions[key] = Object.fromEntries(found.map((o) => [String(o.value), o.label]));
      } catch (e) {
        warnings.push(`Δεν διαβάστηκαν τα ονόματα της παραμέτρου «${key}»: ${message(e)}`);
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    // Statuses: μόνο του ίδιου ιδιοκτήτη με τα rules / rulesets. Η λίστα του myClaim μπορεί να έχει και statuses
    // άλλων (ίδιο δίκτυο), που δεν μας αφορούν και συχνά δεν επιτρέπεται να διαβαστούν.
    // Rules και rulesets έχουν μόνο τον αριθμό κάθε status. Χωρίς τα ονόματα σταματάμε: αλλιώς μια μισή εξαγωγή
    // θα γύριζε τα ονόματα που υπάρχουν ήδη στο portal σε αριθμούς.
    const owners = new Set([...rules, ...rulesets].map((x) => String((x as { owner_id?: unknown }).owner_id ?? '')).filter(Boolean));
    const listed = new Map<string, string>();
    try {
      await pages('statuses/ListCustomStatuses', ['name', 'uuid', 'identification', 'description', 'networkType', 'statusOrder', 'id', 'active'], {}, listed);
    } catch (e) {
      throw new Error(`δεν διαβάστηκαν τα statuses, ${message(e)}`);
    }
    const statusNames = new Map([...listed].filter(([id]) => owners.has(ownerOf.get(`statuses/ListCustomStatuses:${id}`) ?? '')));
    if (!statusNames.size && listed.size) throw new Error('δεν βρέθηκαν statuses του ίδιου ιδιοκτήτη με τα rules');
    const statuses = [...statusNames].map(([id, name]) => ({ id: Number(id), name }));

    // Workflows: κάθε status του πελάτη λέει από πού έρχεται και πού πάει, ανά workflow. Τα κοινά statuses του myClaim
    // (π.χ. «Καταχωρημένο») διαβάζονται μία φορά για το όνομα και τις μεταβάσεις τους, ΧΩΡΙΣ να ακολουθηθούν παραπέρα:
    // συνδέονται με τα workflows όλων των πελατών. Τα ονόματα των workflows είναι στη λίστα «Επεξεργασία τρέχοντος
    // workflow» της σελίδας ενός status, αν έχει ανοίξει.
    const workflows = [...document.querySelectorAll<HTMLOptionElement>('#status-workflowSelector option')]
      .map((o) => ({ id: Number(o.value), name: (o.textContent ?? '').trim() }))
      .filter((o) => o.id > 0 && o.name);
    if (!workflows.length) warnings.push('Δεν βρέθηκαν τα ονόματα των workflows: άνοιξε πρώτα τη σελίδα ενός status και ξανατρέξε την εξαγωγή.');
    const statusDetails: unknown[] = [];
    const own = [...statusNames.keys()];
    const shared = new Set<string>();
    const getStatus = async (id: string) => {
      const s = (await call(`/myClaim/json/statuses/GetStatus?status=${encodeURIComponent(id)}`))?.data;
      if (!s || String(s.id) !== id) throw new Error('άγνωστη απάντηση');
      statusDetails.push(s);
      return s;
    };
    let failedInRow = 0;
    for (const [n, id] of own.entries()) {
      box.textContent = `Εξαγωγή statuses… ${n + 1} / ${own.length}`;
      try {
        const s = await getStatus(id);
        for (const l of [...(s.parents ?? []), ...(s.children ?? [])]) {
          const other = String(l?.status_id ?? '');
          if (/^\d+$/.test(other) && !statusNames.has(other)) shared.add(other);
        }
        failedInRow = 0;
      } catch (e) {
        warnings.push(`Δεν διαβάστηκε το status «${statusNames.get(id)}» (${id}): ${message(e)}`);
        if (++failedInRow === 3) throw new Error(`τρία statuses στη σειρά απέτυχαν, ${message(e)}`);
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    // και όσα κοινά statuses αναφέρουν τα rulesets (για το όνομα)
    for (const rs of rulesets) for (const id of (rs as { statuses?: unknown[] }).statuses ?? []) if (!statusNames.has(String(id))) shared.add(String(id));
    for (const [n, id] of [...shared].entries()) {
      box.textContent = `Εξαγωγή κοινών statuses… ${n + 1} / ${shared.size}`;
      try {
        await getStatus(id);
      } catch {
        // δεν επιτρέπεται ή δεν υπάρχει: το όνομα έρχεται συνήθως και από τις μεταβάσεις
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    const file = {
      format: 'devportal-myclaim-rules', version: 5, host: location.hostname, customerNumber, exportedAt: new Date().toISOString(), warnings,
      statuses, statusDetails, workflows, conditionFields, listOptions, rules, rulesets,
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 1)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `myclaim-${customerNumber}${location.hostname === 'gold.dat.de' ? '-test' : ''}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    alert(`Κατέβηκαν ${rules.length} rules, ${rulesets.length} rulesets και ${statuses.length} statuses.${warnings.length ? `\n\nΠροσοχή:\n${warnings.join('\n')}` : ''}`);
  } catch (e) {
    alert(`Η εξαγωγή σταμάτησε: ${message(e)}.\nΔεν κατέβηκε τίποτα.`);
  } finally {
    box.remove();
    w.__devPortalExport = false;
  }
}

export const myclaimBookmarklet = () => `javascript:${encodeURIComponent(`void (${exportRules})()`)}`;
