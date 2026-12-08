// Ο σελιδοδείκτης «Εξαγωγή από myClaim»: τρέχει μέσα στη σελίδα του myClaim, με τη συνεδρία που έχει ήδη ανοίξει ο χρήστης.

/**
 * Μόνο διαβάζει (ListRules, GetRule, ListRuleSets, GetRuleSet, ListCustomStatuses) και κατεβάζει ένα αρχείο· δεν στέλνει τίποτα πουθενά.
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
  if (location.hostname !== 'www.dat.de' || !location.pathname.startsWith('/myClaim/')) {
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
    const pages = async (path: string, columns: string[], filter: unknown, found: Map<string, string>) => {
      // ίδιες παράμετροι με αυτές που στέλνει η σελίδα του myClaim σε κάθε λίστα
      const rulesList = path.startsWith('rules/');
      const query = `${rulesList ? 'sortColumns[]=name&' : ''}${columns.map((c) => `searchIn[]=${c}`).join('&')}&initialLoad=${rulesList}&recount=true`;
      for (let offset = 0; offset < 1000; ) {
        const data = (await call(`/myClaim/json/${path}?count=50&offset=${offset}&${query}`, { filter }))?.data;
        if (!data || typeof data.total !== 'number') throw new Error('άγνωστη απάντηση από τη λίστα');
        const rows = Array.isArray(data.list) ? data.list : [];
        for (const r of rows) found.set(String(r.id), String(r.name));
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

    // rules και rulesets έχουν μόνο τον αριθμό κάθε status. Χωρίς τα ονόματα σταματάμε: αλλιώς μια μισή εξαγωγή
    // θα γύριζε τα ονόματα που υπάρχουν ήδη στο portal σε αριθμούς.
    const statusNames = new Map<string, string>();
    try {
      await pages('statuses/ListCustomStatuses', ['name', 'uuid', 'identification', 'description', 'networkType', 'statusOrder', 'id', 'active'], {}, statusNames);
    } catch (e) {
      throw new Error(`δεν διαβάστηκαν τα statuses, ${message(e)}`);
    }
    const statuses = [...statusNames].map(([id, name]) => ({ id: Number(id), name }));

    const rules = await read('Rule');
    if (!rules.length) throw new Error('δεν διαβάστηκε κανένα rule');
    let rulesets: unknown[] = [];
    try {
      rulesets = await read('RuleSet');
    } catch (e) {
      warnings.push(`Τα rulesets δεν διαβάστηκαν (${message(e)}). Το αρχείο έχει μόνο rules.`);
    }

    const file = { format: 'devportal-myclaim-rules', version: 2, customerNumber, exportedAt: new Date().toISOString(), warnings, statuses, rules, rulesets };
    const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 1)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `myclaim-${customerNumber}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    alert(`Κατέβηκαν ${rules.length} rules και ${rulesets.length} rulesets.${warnings.length ? `\n\nΠροσοχή:\n${warnings.join('\n')}` : ''}`);
  } catch (e) {
    alert(`Η εξαγωγή σταμάτησε: ${message(e)}.\nΔεν κατέβηκε τίποτα.`);
  } finally {
    box.remove();
    w.__devPortalExport = false;
  }
}

export const myclaimBookmarklet = () => `javascript:${encodeURIComponent(`void (${exportRules})()`)}`;
