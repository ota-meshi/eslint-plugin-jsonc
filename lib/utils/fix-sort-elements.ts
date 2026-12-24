import {
  isClosingBraceToken,
  isClosingBracketToken,
  isClosingParenToken,
  isCommaToken,
  isCommentToken,
  isNotCommaToken,
  isOpeningParenToken,
} from "@eslint-community/eslint-utils";
import type { Rule, AST as ESLintAST } from "eslint";
import type { AST } from "jsonc-eslint-parser";
import type {
  JSONCComment,
  JSONCSourceCode,
  JSONCToken,
} from "../language/index.ts";
import type { RuleTextEditor } from "@eslint/core";

export type AroundTarget =
  | {
      before: JSONCToken;
      after: JSONCToken;
      node?: AST.JSONNode | undefined;
    }
  | {
      before: JSONCToken;
      after: JSONCToken;
      node?: undefined;
    };
type NodeTarget = { node: AST.JSONNode; before?: undefined; after?: undefined };
type Target = NodeTarget | AroundTarget;
type TargetMoveInfo = {
  insertCode: string;
  removeRanges: ESLintAST.Range[];
  // The last token of the previous element
  prevLast: JSONCToken | JSONCComment;
  // The last token of the target element
  last: JSONCToken | JSONCComment;
};
/**
 * Fixed by moving the target element down for sorting.
 */
export function* fixToMoveDownForSorting(
  fixer: RuleTextEditor<JSONCToken | JSONCComment>,
  sourceCode: JSONCSourceCode,
  target: Target,
  to: Target,
): IterableIterator<Rule.Fix> {
  const targetInfo = calcTargetMoveDownInfo(sourceCode, target);

  const toEndInfo = getElementEndInfo(sourceCode, to);

  let { insertCode, removeRanges, hasLeadingComma } = targetInfo;
  if (toEndInfo.trailingComma) {
    if (
      hasLeadingComma &&
      toEndInfo.last.range[1] <= toEndInfo.trailingComma.range[0]
    ) {
      yield fixer.removeRange(toEndInfo.trailingComma.range);
    }
    hasLeadingComma = true;
    insertCode = targetInfo.withTrailingComma.insertCode;
    removeRanges = targetInfo.withTrailingComma.removeRanges;
  }

  let insertRange = [
    toEndInfo.last.range[1],
    toEndInfo.last.range[1],
  ] as ESLintAST.Range;
  const toNextToken = sourceCode.getTokenAfter(toEndInfo.last, {
    includeComments: true,
  })!;
  if (toNextToken.loc.start.line - toEndInfo.last.loc.end.line > 1) {
    // If there are blank lines, the element is inserted after the blank lines.
    const offset = sourceCode.getIndexFromLoc({
      line: toNextToken.loc.start.line - 1,
      column: 0,
    });
    insertRange = [offset, offset];
  } else {
    insertCode = getLineBreakIfNeeded(toEndInfo.last, insertCode) + insertCode;
  }
  insertCode += getLineBreakIfNeeded(
    targetInfo.last,
    sourceCode.text.slice(insertRange[1]),
  );
  if (!hasLeadingComma) {
    if (to.node) {
      yield fixer.insertTextAfterRange(
        getLastTokenOfNode(sourceCode, to.node).range,
        ",",
      );
    } else {
      yield fixer.insertTextBeforeRange(to.after.range, ",");
    }
  }
  yield fixer.insertTextAfterRange(insertRange, insertCode);

  yield* removeTarget(fixer, sourceCode, { ...targetInfo, removeRanges });
}

/**
 * Fixed by moving the target element up for sorting.
 */
export function* fixToMoveUpForSorting(
  fixer: RuleTextEditor<JSONCToken | JSONCComment>,
  sourceCode: JSONCSourceCode,
  target: Target,
  to: Target,
): IterableIterator<Rule.Fix> {
  const targetInfo = calcTargetMoveUpInfo(sourceCode, target);
  let { insertCode } = targetInfo;

  const toPrevInfo = getPrevElementInfo(sourceCode, to);

  if (
    toPrevInfo.leadingComma &&
    toPrevInfo.prevLast.range[1] <= toPrevInfo.leadingComma.range[0]
  ) {
    yield fixer.removeRange(toPrevInfo.leadingComma.range);
  }

  let insertRange = [
    toPrevInfo.prevLast.range[1],
    toPrevInfo.prevLast.range[1],
  ] as ESLintAST.Range;
  const toBeforeNextToken = sourceCode.getTokenAfter(toPrevInfo.prevLast, {
    includeComments: true,
  })!;
  if (toBeforeNextToken.loc.start.line - toPrevInfo.prevLast.loc.end.line > 1) {
    // If there are blank lines, the element is inserted after the blank lines.
    const offset = sourceCode.getIndexFromLoc({
      line: toBeforeNextToken.loc.start.line - 1,
      column: 0,
    });
    insertRange = [offset, offset];
  } else {
    insertCode =
      getLineBreakIfNeeded(toPrevInfo.prevLast, insertCode) + insertCode;
  }
  insertCode += getLineBreakIfNeeded(
    targetInfo.last,
    sourceCode.text.slice(insertRange[1]),
  );
  yield fixer.insertTextAfterRange(insertRange, insertCode);

  yield* removeTarget(fixer, sourceCode, targetInfo);
}

/**
 * Remove the target element from its original position.
 */
function* removeTarget(
  fixer: RuleTextEditor<JSONCToken | JSONCComment>,
  sourceCode: JSONCSourceCode,
  targetInfo: TargetMoveInfo,
): IterableIterator<Rule.Fix> {
  const lineBreak = getLineBreakIfNeeded(
    targetInfo.prevLast,
    sourceCode.text.slice(targetInfo.last.range[1]),
  );
  if (lineBreak) {
    yield fixer.insertTextAfterRange(targetInfo.prevLast.range, lineBreak);
  }
  for (const removeRange of targetInfo.removeRanges) {
    yield fixer.removeRange(removeRange);
  }
}

/**
 * Get the line break that keeps the given text from becoming part of the line comment before it.
 */
function getLineBreakIfNeeded(
  before: JSONCToken | JSONCComment,
  text: string,
): string {
  return before.type === "Line" && !/^\s*?[\n\r]/u.test(text) ? "\n" : "";
}

/**
 * Calculate the fix information of the target element to be moved down for sorting.
 */
function calcTargetMoveDownInfo(
  sourceCode: JSONCSourceCode,
  target: Target,
): TargetMoveInfo & {
  hasLeadingComma: boolean;
  withTrailingComma: {
    insertCode: string;
    removeRanges: ESLintAST.Range[];
  };
} {
  const nodeStartIndex = target.node
    ? getFirstTokenOfNode(sourceCode, target.node).range[0]
    : target.before.range[1];

  const endInfo = getElementEndInfo(sourceCode, target);
  const prevInfo = getPrevElementInfo(sourceCode, target);

  let insertCode = sourceCode.text.slice(
    prevInfo.prevLast.range[1],
    nodeStartIndex,
  );
  const removeRanges: ESLintAST.Range[] = [
    [prevInfo.prevLast.range[1], nodeStartIndex],
  ];
  const hasLeadingComma =
    prevInfo.leadingComma &&
    prevInfo.prevLast.range[1] <= prevInfo.leadingComma.range[0];

  let withTrailingComma: {
    insertCode: string;
    removeRanges: ESLintAST.Range[];
  };

  const suffixRange: ESLintAST.Range = [nodeStartIndex, endInfo.last.range[1]];
  const suffix = sourceCode.text.slice(...suffixRange);
  if (
    endInfo.trailingComma &&
    endInfo.trailingComma.range[1] <= endInfo.last.range[1]
  ) {
    withTrailingComma = {
      insertCode: `${insertCode}${suffix}`,
      removeRanges: [...removeRanges, suffixRange],
    };
    insertCode += `${sourceCode.text.slice(nodeStartIndex, endInfo.trailingComma.range[0])}${sourceCode.text.slice(endInfo.trailingComma.range[1], endInfo.last.range[1])}`;

    if (!hasLeadingComma) {
      if (endInfo.trailingComma) {
        removeRanges.push(endInfo.trailingComma.range);
      }
    }
    removeRanges.push(
      [nodeStartIndex, endInfo.trailingComma.range[0]],
      [endInfo.trailingComma.range[1], endInfo.last.range[1]],
    );
  } else {
    if (!hasLeadingComma) {
      if (endInfo.trailingComma) {
        removeRanges.push(endInfo.trailingComma.range);
      }
    }
    withTrailingComma = {
      insertCode: `${insertCode},${suffix}`,
      removeRanges: [...removeRanges, suffixRange],
    };
    insertCode += suffix;
    removeRanges.push(suffixRange);
  }

  return {
    insertCode,
    removeRanges,
    hasLeadingComma: Boolean(hasLeadingComma),
    withTrailingComma,
    prevLast: prevInfo.prevLast,
    last: endInfo.last,
  };
}

/**
 * Calculate the fix information of the target element to be moved up for sorting.
 */
function calcTargetMoveUpInfo(
  sourceCode: JSONCSourceCode,
  target: Target,
): TargetMoveInfo {
  const nodeEndIndex = target.node
    ? getLastTokenOfNode(sourceCode, target.node).range[1]
    : target.after.range[0];

  const endInfo = getElementEndInfo(sourceCode, target);
  const prevInfo = getPrevElementInfo(sourceCode, target);

  let insertCode: string;

  const removeRanges: ESLintAST.Range[] = [];
  if (
    prevInfo.leadingComma &&
    prevInfo.prevLast.range[1] <= prevInfo.leadingComma.range[0]
  ) {
    insertCode = `${sourceCode.text.slice(
      prevInfo.prevLast.range[1],
      prevInfo.leadingComma.range[0],
    )}${sourceCode.text.slice(prevInfo.leadingComma.range[1], nodeEndIndex)}`;
    removeRanges.push(
      [prevInfo.prevLast.range[1], prevInfo.leadingComma.range[0]],
      [prevInfo.leadingComma.range[1], nodeEndIndex],
    );
  } else {
    insertCode = sourceCode.text.slice(
      prevInfo.prevLast.range[1],
      nodeEndIndex,
    );
    removeRanges.push([prevInfo.prevLast.range[1], nodeEndIndex]);
  }

  const hasTrailingComma =
    endInfo.trailingComma &&
    endInfo.trailingComma.range[1] <= endInfo.last.range[1];
  if (!hasTrailingComma) {
    insertCode += ",";
    if (prevInfo.leadingComma) {
      removeRanges.push(prevInfo.leadingComma.range);
    }
  }
  insertCode += sourceCode.text.slice(nodeEndIndex, endInfo.last.range[1]);
  removeRanges.push([nodeEndIndex, endInfo.last.range[1]]);

  return {
    insertCode,
    removeRanges,
    prevLast: prevInfo.prevLast,
    last: endInfo.last,
  };
}

/**
 * Get the first token of the node.
 */
function getFirstTokenOfNode(
  sourceCode: JSONCSourceCode,
  node: AST.JSONNode | JSONCToken,
): JSONCToken {
  let token = sourceCode.getFirstToken(node);
  let target: JSONCToken | null = token;
  while (
    (target = sourceCode.getTokenBefore(token)) &&
    isOpeningParenToken(target)
  ) {
    token = target;
  }
  return token;
}

/**
 * Get the last token of the node.
 */
function getLastTokenOfNode(
  sourceCode: JSONCSourceCode,
  node: AST.JSONNode | JSONCToken,
): JSONCToken {
  let token = sourceCode.getLastToken(node);
  let target: JSONCToken | null = token;
  while (
    (target = sourceCode.getTokenAfter(token)) &&
    isClosingParenToken(target)
  ) {
    token = target;
  }
  return token;
}

/**
 * Get the end of the target element and the next element and token information.
 */
function getElementEndInfo(
  sourceCode: JSONCSourceCode,
  target: Target | { node: JSONCToken },
): {
  // Trailing comma
  trailingComma: JSONCToken | null;
  // Next element token
  nextElement: JSONCToken | null;
  // The last token of the target element
  last: JSONCToken | JSONCComment;
} {
  const afterToken = target.node
    ? sourceCode.getTokenAfter(getLastTokenOfNode(sourceCode, target.node))!
    : target.after;
  if (isNotCommaToken(afterToken)) {
    // If there is no comma, the element is the last element.
    return {
      trailingComma: null,
      nextElement: null,
      last: getLastTokenWithTrailingComments(sourceCode, target),
    };
  }
  const comma = afterToken;
  const nextElement = sourceCode.getTokenAfter(afterToken)!;
  if (isCommaToken(nextElement)) {
    // If the next element is empty,
    // the position of the comma is the end of the element's range.
    return {
      trailingComma: comma,
      nextElement: null,
      last: comma,
    };
  }
  if (isClosingBraceToken(nextElement) || isClosingBracketToken(nextElement)) {
    // If the next token is a closing brace or bracket,
    // the position of the comma is the end of the element's range.
    return {
      trailingComma: comma,
      nextElement: null,
      last: getLastTokenWithTrailingComments(sourceCode, target),
    };
  }

  const node = target.node;

  if (node && node.loc.end.line === nextElement.loc.start.line) {
    // There is no line break between the target element and the next element.
    return {
      trailingComma: comma,
      nextElement,
      last: comma,
    };
  }
  // There are line breaks between the target element and the next element.
  if (
    node &&
    node.loc.end.line < comma.loc.start.line &&
    comma.loc.end.line < nextElement.loc.start.line
  ) {
    // If there is a line break between the target element and a comma and the next element,
    // the position of the comma is the end of the element's range.
    return {
      trailingComma: comma,
      nextElement,
      last: comma,
    };
  }

  return {
    trailingComma: comma,
    nextElement,
    last: getLastTokenWithTrailingComments(sourceCode, target),
  };
}

/**
 * Get the last token of the target element with trailing comments.
 */
function getLastTokenWithTrailingComments(
  sourceCode: JSONCSourceCode,
  target: Target | { node: JSONCToken },
) {
  if (!target.node) {
    return sourceCode.getTokenBefore(target.after, {
      includeComments: true,
    })!;
  }
  const node = target.node;
  let last: JSONCToken | JSONCComment = getLastTokenOfNode(sourceCode, node);
  let after: JSONCToken | JSONCComment | null;
  while (
    (after = sourceCode.getTokenAfter(last, {
      includeComments: true,
    })) &&
    (isCommentToken(after) || isCommaToken(after)) &&
    node.loc.end.line === after.loc.end.line
  ) {
    last = after;
  }
  return last;
}

/**
 * Get the previous element and token information.
 */
function getPrevElementInfo(
  sourceCode: JSONCSourceCode,
  target: Target,
): {
  // Previous element token
  prevElement: JSONCToken | null;
  // Leading comma
  leadingComma: JSONCToken | null;
  // The last token of the previous element
  prevLast: JSONCToken | JSONCComment;
} {
  const beforeToken = target.node
    ? sourceCode.getTokenBefore(getFirstTokenOfNode(sourceCode, target.node))!
    : target.before;
  if (isNotCommaToken(beforeToken)) {
    // If there is no comma, the element is the first element.
    return {
      prevElement: null,
      leadingComma: null,
      prevLast: beforeToken,
    };
  }
  const comma = beforeToken;
  const prevElement = sourceCode.getTokenBefore(beforeToken)!;

  if (isCommaToken(prevElement)) {
    // If the previous element is empty,
    // the position of the comma is the end of the previous element's range.
    return {
      prevElement: null,
      leadingComma: comma,
      prevLast: comma,
    };
  }

  const endInfo = getElementEndInfo(sourceCode, { node: prevElement });

  return {
    prevElement,
    leadingComma: endInfo.trailingComma,
    prevLast: endInfo.last,
  };
}
