import DOMPurify from 'dompurify';

export type FormAnswers = Record<string, string | number | boolean | string[]>;

type Choice = HTMLInputElement;

/** Radio and checkbox groups by name, in form order. */
function choiceGroups(form: HTMLFormElement) {
  const choices = [...form.querySelectorAll<Choice>('input[type=radio][name], input[type=checkbox][name]')];
  return Map.groupBy(choices, choice => choice.name);
}

function addOther(group: Choice[]) {
  const holders = group.map(choice => choice.closest('label') ?? choice);
  if (holders.some(holder => /^\s*other\b/i.test(holder.textContent ?? ''))) return;
  const first = group[0]!;
  const other = document.createElement('input');
  other.type = 'text';
  other.placeholder = 'Something else';
  other.setAttribute('aria-label', 'Something else');
  other.dataset.other = first.name;
  if (first.type === 'radio') {
    const required = group.some(choice => choice.required);
    other.addEventListener('input', () => {
      const typed = other.value.trim() !== '';
      for (const choice of group) {
        if (typed) choice.checked = false;
        choice.required = required && !typed;
      }
    });
    for (const choice of group) choice.addEventListener('change', () => (other.value = ''));
  }
  holders.at(-1)!.after(other);
}

/** Turns each `<card name>` of a `<booldeck>` into a yes/no question. */
function convertCard(card: Element) {
  const deck = card.closest('booldeck');
  const field = document.createElement('fieldset');
  field.append(...card.childNodes);
  for (const [value, fallback] of [
    ['yes', 'Yes'],
    ['no', 'No'],
  ] as const) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = card.getAttribute('name') ?? '';
    input.value = value;
    input.dataset.card = '';
    label.append(input, card.getAttribute(value) ?? deck?.getAttribute(value) ?? fallback);
    field.append(label);
  }
  card.replaceWith(field);
}

/** Builds the form an agent wrote for its `ask` tool, sanitized and with free-text answers added. */
export function buildForm(html: string): HTMLFormElement {
  const clean = DOMPurify.sanitize(html, {
    ADD_TAGS: ['booldeck', 'card'],
    ADD_ATTR: ['yes', 'no'],
    FORBID_TAGS: ['button', 'style', 'a'],
    FORBID_ATTR: ['style', 'action', 'formaction', 'target'],
    SANITIZE_DOM: false, // It drops fields whose name matches a document property, such as `title`.
    RETURN_DOM_FRAGMENT: true,
  });
  const form = clean?.querySelector('form') ?? document.createElement('form');
  for (const card of form.querySelectorAll('card')) convertCard(card);
  for (const group of choiceGroups(form).values()) {
    if (group.length > 1 && group[0]!.dataset.card === undefined) addOther(group);
  }
  return form;
}

/** Collects answers in the shape omp's `ask` tool validates (omp://rpc.md, Inbound response). */
export function readForm(form: HTMLFormElement): FormAnswers {
  const answers: FormAnswers = {};
  const otherText = (name: string) => form.querySelector<HTMLInputElement>(`input[data-other="${CSS.escape(name)}"]`)?.value.trim() ?? '';

  for (const field of form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input[name], textarea[name], select[name]')) {
    if (field.disabled || field.type === 'radio' || field.type === 'checkbox') continue;
    if (field instanceof HTMLSelectElement) {
      const picked = [...field.selectedOptions].map(option => option.value);
      if (field.multiple && field.options.length > 1) answers[field.name] = picked;
      else if (picked[0]) answers[field.name] = picked[0];
    } else if (field.type === 'number' || field.type === 'range') {
      if (field.value !== '') answers[field.name] = Number(field.value);
    } else {
      answers[field.name] = field.value;
    }
  }
  for (const [name, group] of choiceGroups(form)) {
    const picked = group.filter(choice => choice.checked && !choice.disabled).map(choice => choice.value);
    if (group[0]!.dataset.card !== undefined) {
      if (picked[0]) answers[name] = picked[0] === 'yes';
    } else if (group[0]!.type === 'checkbox' && group.length > 1) {
      const other = otherText(name);
      answers[name] = other ? [...picked, other] : picked;
    } else {
      const value = otherText(name) || picked[0];
      if (value) answers[name] = value;
    }
  }
  return answers;
}
