import { ArcaProtocolError, ArcaValidationError } from './errors';

const invalidCharacters = /[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u;
const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const escapedCharacters: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };

export function tag(name: string, value: string | number | undefined): string {
  if (value === undefined) return '';
  const content = String(value);
  if (invalidCharacters.test(content)) throw new ArcaValidationError(name, 'contiene caracteres inválidos para XML');
  return element(name, content.replace(/[&<>"']/g, (char) => escapedCharacters[char]));
}

/** Only for names and attribute declarations defined by the service contract. */
export function element(name: string, content: string, namespace?: string): string {
  return `<${name}${namespace ? ` xmlns="${namespace}"` : ''}>${content}</${name}>`;
}

export interface XmlNode {
  name: string;
  namespace: string;
  children: XmlNode[];
  text: string;
}

function invalidXml(): never {
  throw new ArcaProtocolError('XML de ARCA inválido o no compatible');
}

function unescapeXml(text: string): string {
  return text.replace(/&([^&;]*;)?/g, (_, entity: string | undefined) => {
    const name = entity?.slice(0, -1) ?? '';
    if (Object.hasOwn(entities, name)) return entities[name];
    let codePoint: number;
    if (/^#x[0-9a-f]+$/i.test(name)) codePoint = parseInt(name.slice(2), 16);
    else if (/^#\d+$/.test(name)) codePoint = Number(name.slice(1));
    else return invalidXml();
    if (codePoint > 0x10ffff) return invalidXml();
    const char = String.fromCodePoint(codePoint);
    return invalidCharacters.test(char) ? invalidXml() : char;
  });
}

/** The supported XML subset covers SOAP and TRA/TA. DTDs and entities declared in documents are rejected. */
export function parseXml(xml: string): XmlNode {
  if (invalidCharacters.test(xml)) return invalidXml();
  const token = /<!--([\s\S]*?)-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?xml\s+[^?]*\?>|<\/([A-Za-z_][\w.:-]*)\s*>|<([A-Za-z_][\w.:-]*)((?:[^<>"']|"[^"<]*"|'[^'<]*')*)>|([^<]+)/y;
  const stack: { qualifiedName: string; node: XmlNode; namespaces: ReadonlyMap<string, string> }[] = [];
  const defaultNamespaces = new Map([['xml', 'http://www.w3.org/XML/1998/namespace']]);
  let root: XmlNode | undefined;
  let position = 0;
  while (position < xml.length) {
    token.lastIndex = position;
    const match = token.exec(xml);
    if (!match) return invalidXml();
    const [raw, comment, cdata, closingName, openingName, attributesAndClose, content] = match;
    const parent = stack.at(-1);
    if (comment !== undefined) {
      if (comment.includes('--')) return invalidXml();
    } else if (cdata !== undefined) {
      if (!parent) return invalidXml();
      parent.node.text += cdata;
    } else if (closingName) {
      if (stack.pop()?.qualifiedName !== closingName) return invalidXml();
    } else if (openingName) {
      if ((!parent && root) || stack.length >= 64) return invalidXml();
      const selfClosing = attributesAndClose.endsWith('/');
      const attributes = selfClosing ? attributesAndClose.slice(0, -1) : attributesAndClose;
      const namespaces = new Map(parent?.namespaces ?? defaultNamespaces);
      const attribute = /\s+([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
      const seen = new Set<string>();
      while (attribute.lastIndex < attributes.length) {
        const start = attribute.lastIndex;
        const parsed = attribute.exec(attributes);
        if (!parsed) {
          if (attributes.slice(start).trim()) return invalidXml();
          break;
        }
        if (seen.has(parsed[1])) return invalidXml();
        seen.add(parsed[1]);
        const value = unescapeXml(parsed[2] ?? parsed[3]);
        if (parsed[1] === 'xmlns') namespaces.set('', value);
        if (parsed[1].startsWith('xmlns:')) namespaces.set(parsed[1].slice(6), value);
      }
      const parts = openingName.split(':');
      const name = parts.at(-1)!;
      const namespace = namespaces.get(parts.length === 1 ? '' : parts[0]);
      if (parts.length > 2 || !name || (parts.length === 2 && !namespace)) return invalidXml();
      const node: XmlNode = { name, namespace: namespace ?? '', children: [], text: '' };
      if (parent) parent.node.children.push(node);
      else root = node;
      if (!selfClosing) stack.push({ qualifiedName: openingName, node, namespaces });
    } else if (content !== undefined) {
      if (parent) parent.node.text += unescapeXml(content);
      else if (content.trim()) return invalidXml();
    } else if (!raw.startsWith('<?xml') || (position !== 0 && xml.slice(0, position) !== '\ufeff')) {
      return invalidXml();
    }
    position = token.lastIndex;
  }
  if (!root || stack.length) return invalidXml();
  return root;
}

export function assertNamespace(node: XmlNode, namespace: string): void {
  if (node.namespace !== namespace) invalidXml();
  for (const nested of node.children) assertNamespace(nested, namespace);
}

export function child(node: XmlNode | undefined, name: string): XmlNode | undefined {
  const matches = node?.children.filter((item) => item.name === name);
  if (matches && matches.length > 1) return invalidXml();
  return matches?.[0];
}

export function requiredChild(node: XmlNode, name: string): XmlNode {
  const item = child(node, name);
  if (!item) throw new ArcaProtocolError(`Falta ${name} en la respuesta de ARCA`);
  return item;
}

export function field(node: XmlNode | undefined, name: string): string | undefined {
  const item = child(node, name);
  if (item?.children.length) return invalidXml();
  return item?.text.trim() || undefined;
}

export function requiredField(node: XmlNode, name: string): string {
  const value = field(node, name);
  if (value === undefined) throw new ArcaProtocolError(`Falta ${name} en la respuesta de ARCA`);
  return value;
}

export function integerField(node: XmlNode, name: string): number {
  const value = requiredField(node, name);
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number)) {
    throw new ArcaProtocolError(`${name} inválido en la respuesta de ARCA`);
  }
  return number;
}

export function entries(node: XmlNode | undefined, name: string): XmlNode[] {
  return node?.children.filter((item) => item.name === name) ?? [];
}
