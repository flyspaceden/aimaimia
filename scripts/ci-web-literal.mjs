import { frontendCompiler } from './ci-frontend-syntax.mjs';

// 网页 L0 判定：两版代码的语法树必须完全同构，只允许“给人看的字面量”变化。
// 任何结构、标识符、调用、导入、路径、权限码的变化都返回 false，交给完整门禁。

// 可见文案或样式类 JSX 属性
const DISPLAY_ATTRS = new Set([
  'title', 'subTitle', 'subtitle', 'label', 'placeholder', 'tooltip', 'description', 'extra', 'alt',
  'okText', 'cancelText', 'content', 'message', 'emptyText', 'addonBefore', 'addonAfter', 'help',
  'text', 'color', 'className', 'aria-label', 'headerTitle', 'tab', 'checkedChildren', 'unCheckedChildren',
]);
// 对象字面量中的可见文案键（如 columns 的 title、Modal 配置的 content）
const DISPLAY_KEYS = new Set([
  'title', 'subTitle', 'subtitle', 'label', 'placeholder', 'tooltip', 'description', 'extra', 'alt',
  'okText', 'cancelText', 'content', 'message', 'emptyText', 'help', 'text', 'color', 'headerTitle',
]);
// 看起来像路径、地址、权限码、标识符的字符串不算文案
const PATH_LIKE = /^(?:\/|\.{1,2}\/|https?:|[\w.-]+:[\w.*:-]+$|[A-Za-z_$][\w$.-]*$)/;
const HUMAN_TEXT = /[㐀-鿿＀-￯]|\s/;
const CSS_VALUE = /^(?:#[0-9a-fA-F]{3,8}|(?:rgba?|hsla?)\([^)]*\)|-?\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw)?(?:\s+-?\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw)?)*|bold|normal|center|left|right|none|flex|block|inline-block|transparent)$/;

function nameOf(ts, name) {
  if (!name) return '';
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isPrivateIdentifier?.(name)) return name.text;
  if (ts.isJsxNamespacedName?.(name)) return `${name.namespace.text}:${name.name.text}`;
  return name.getText();
}

// 改动后含 HTML 标记、网址、脚本协议的字符串一律不算文案（防止借“改字”注入内容）
const DANGEROUS_TEXT = /[<>\\]|https?:|\/\/|url\s*[(=]|image-set|javascript:|data:|@import|@use|@forward|expression\(|&#/i;

// 样式值：必须是 style={{ 属性: 值 }}（可嵌套对象）里某个属性的直接取值，不能在条件、计算或调用里
function insideStyleObject(ts, node) {
  let cur = node;
  if (!cur.parent || !ts.isPropertyAssignment(cur.parent) || cur.parent.initializer !== cur) return false;
  cur = cur.parent;
  for (let up = cur.parent; up; up = up.parent) {
    if (ts.isObjectLiteralExpression(up) || ts.isPropertyAssignment(up)) continue;
    if (ts.isJsxExpression(up)) return Boolean(up.parent && ts.isJsxAttribute(up.parent) && nameOf(ts, up.parent.name) === 'style');
    return false;
  }
  return false;
}

function stringChangeAllowed(ts, node, oldText, newText) {
  if (DANGEROUS_TEXT.test(newText) || DANGEROUS_TEXT.test(oldText)) return false;
  if (PATH_LIKE.test(oldText) || PATH_LIKE.test(newText)) {
    // 颜色、尺寸等样式值允许，其它像路径/标识符的一律不算文案
    return CSS_VALUE.test(oldText) && CSS_VALUE.test(newText) && (insideStyleObject(ts, node) || isDisplayAttrOrKey(ts, node));
  }
  if (insideStyleObject(ts, node)) return true;
  if (isDisplayAttrOrKey(ts, node)) return true;
  // 其它位置只在“提示框参数”或“JSX 显示表达式”里接受给人看的文字；
  // 比较、switch、映射表里的中文可能参与逻辑判断，不放行
  return HUMAN_TEXT.test(oldText) && HUMAN_TEXT.test(newText) && (isNoticeArgument(ts, node) || isJsxDisplayExpression(ts, node));
}

const NOTICE_CALLEE = /^(?:message|notification|modal|Modal)\.(?:success|error|warning|warn|info|open|loading|confirm)$/;
function isNoticeArgument(ts, node) {
  const parent = node.parent;
  return Boolean(parent && ts.isCallExpression(parent) && parent.arguments.includes(node) && NOTICE_CALLEE.test(parent.expression.getText()));
}

// {cond ? '有货' : '缺货'} / {name || '未命名'} 这类直接渲染的表达式
function isJsxDisplayExpression(ts, node) {
  for (let cur = node.parent; cur; cur = cur.parent) {
    if (ts.isJsxExpression(cur)) {
      if (cur.parent && ts.isJsxElement(cur.parent) && /^(?:style|script)$/i.test(cur.parent.openingElement.tagName.getText())) return false;
      return Boolean(cur.parent && (ts.isJsxElement(cur.parent) || ts.isJsxFragment(cur.parent)));
    }
    if (ts.isConditionalExpression(cur)) {
      if (cur.condition.pos <= node.pos && node.end <= cur.condition.end) return false;
      continue;
    }
    if (ts.isBinaryExpression(cur) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(cur.operatorToken.kind)) continue;
    if (ts.isParenthesizedExpression(cur) || ts.isTemplateSpan(cur) || ts.isTemplateExpression(cur)) continue;
    return false;
  }
  return false;
}

// 对象里的 title/label 等：对象只能位于 JSX 属性、变量声明或提示框参数中；
// 进入其它函数调用（如 api.post(url, { title })）说明是提交的数据，不算文案
function displayObjectContext(ts, objectLiteral) {
  for (let up = objectLiteral.parent; up; up = up.parent) {
    if (ts.isObjectLiteralExpression(up) || ts.isArrayLiteralExpression(up) || ts.isPropertyAssignment(up) || ts.isParenthesizedExpression(up)) continue;
    if (ts.isJsxExpression(up)) return Boolean(up.parent && ts.isJsxAttribute(up.parent));
    if (ts.isVariableDeclaration(up)) return true;
    if (ts.isCallExpression(up)) return NOTICE_CALLEE.test(up.expression.getText());
    return false;
  }
  return false;
}

function isDisplayAttrOrKey(ts, node) {
  let parent = node.parent;
  if (parent && ts.isJsxExpression(parent)) parent = parent.parent;
  if (parent && ts.isJsxAttribute(parent)) {
    const tag = parent.parent?.parent?.tagName?.getText?.() || '';
    if (/^(?:meta|iframe|script|style|link|base|form|a|img|object|embed)$/.test(tag)) return false;
    return DISPLAY_ATTRS.has(nameOf(ts, parent.name));
  }
  if (parent && ts.isPropertyAssignment(parent) && parent.initializer === node) {
    return DISPLAY_KEYS.has(nameOf(ts, parent.name)) && displayObjectContext(ts, parent.parent);
  }
  return false;
}

function jsxTextInsideCode(ts, node) {
  const element = node.parent;
  const tag = element && ts.isJsxElement(element) ? element.openingElement.tagName.getText() : '';
  return /^(?:script|style)$/i.test(tag);
}

function literalChangeAllowed(ts, oldNode, newNode, oldStrings) {
  const kind = oldNode.kind;
  if (kind === ts.SyntaxKind.JsxText) return !jsxTextInsideCode(ts, newNode);
  if (kind === ts.SyntaxKind.StringLiteral || kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral) {
    // 同一字符串在原文件其它位置也出现时，可能被拿来比较或做键，改它会改变逻辑
    if ((oldStrings.get(oldNode.text) || 0) > 1) return false;
    return stringChangeAllowed(ts, newNode, oldNode.text, newNode.text);
  }
  if (kind === ts.SyntaxKind.TemplateHead || kind === ts.SyntaxKind.TemplateMiddle || kind === ts.SyntaxKind.TemplateTail) {
    let template = newNode.parent;
    if (template && ts.isTemplateSpan(template)) template = template.parent;
    if (!template || !ts.isTemplateExpression(template)) return false;
    if (DANGEROUS_TEXT.test(oldNode.text) || DANGEROUS_TEXT.test(newNode.text)) return false;
    return HUMAN_TEXT.test(oldNode.text) && HUMAN_TEXT.test(newNode.text) && (isNoticeArgument(ts, template) || isJsxDisplayExpression(ts, template));
  }
  if (kind === ts.SyntaxKind.NumericLiteral) return insideStyleObject(ts, newNode);
  return false;
}

const LITERAL_KINDS = (ts) => new Set([
  ts.SyntaxKind.JsxText, ts.SyntaxKind.StringLiteral, ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateHead, ts.SyntaxKind.TemplateMiddle, ts.SyntaxKind.TemplateTail, ts.SyntaxKind.NumericLiteral,
]);

export function webLiteralOnly(before, after, { fileName = 'page.tsx' } = {}) {
  const ts = frontendCompiler();
  const scriptKind = fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const parse = (text) => ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, scriptKind);
  const oldFile = parse(before), newFile = parse(after);
  if (oldFile.parseDiagnostics.length || newFile.parseDiagnostics.length) return false;
  const literals = LITERAL_KINDS(ts);
  const oldStrings = new Map();
  const collect = (node) => {
    if (node.kind === ts.SyntaxKind.StringLiteral || node.kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral) oldStrings.set(node.text, (oldStrings.get(node.text) || 0) + 1);
    ts.forEachChild(node, collect);
  };
  collect(oldFile);
  let changed = false;
  const compare = (a, b) => {
    if (a.kind !== b.kind) return false;
    if (literals.has(a.kind)) {
      const oldText = a.kind === ts.SyntaxKind.JsxText ? a.text.trim() : a.text;
      const newText = b.kind === ts.SyntaxKind.JsxText ? b.text.trim() : b.text;
      if (oldText === newText) return true;
      changed = true;
      return literalChangeAllowed(ts, a, b, oldStrings);
    }
    const ak = [], bk = [];
    ts.forEachChild(a, (child) => { ak.push(child); });
    ts.forEachChild(b, (child) => { bk.push(child); });
    if (ak.length !== bk.length) return false;
    // 运算符（!a / -a）、声明关键字（let / const）、注释等不在子节点中，逐字比较子节点之外的文本
    if (skeleton(a, ak) !== skeleton(b, bk)) return false;
    return ak.every((child, i) => compare(child, bk[i]));
  };
  const skeleton = (node, kids) => {
    const text = node.getSourceFile().text;
    let out = '', pos = node.getStart();
    for (const kid of kids) {
      const start = Math.max(pos, kid.getStart());
      out += text.slice(pos, start) + '\u0000';
      pos = Math.max(pos, kid.getEnd());
    }
    out += text.slice(pos, node.getEnd());
    return out.replace(/\s+/g, ' ').trim();
  };
  return compare(oldFile, newFile) && changed;
}

// HTML 只允许标签之间的文字变化：标签（含属性）序列必须逐字相同，<script>/<style> 内的内容不许改
export function htmlTextOnly(before, after) {
  const split = (html) => html.split(/(<[^>]*>)/);
  const a = split(before), b = split(after);
  if (a.length !== b.length) return false;
  let changed = false, inCode = '';
  for (let i = 0; i < a.length; i += 1) {
    if (i % 2 === 1) {
      if (a[i] !== b[i]) return false;
      const open = a[i].match(/^<\s*(script|style)\b/i);
      const close = a[i].match(/^<\s*\/\s*(script|style)\b/i);
      // 只有与打开标签同名的关闭标签才结束代码段（防止 <script> 里的 "</style>" 字符串提前结束）
      if (!inCode && open) inCode = open[1].toLowerCase();
      else if (inCode && close && close[1].toLowerCase() === inCode) inCode = '';
      continue;
    }
    if (a[i] === b[i]) continue;
    if (inCode || /[<>\\]|https?:|javascript:|&#|url\s*\(/i.test(a[i] + b[i])) return false;
    changed = true;
  }
  return changed;
}
