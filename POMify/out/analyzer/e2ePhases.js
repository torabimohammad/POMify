export function analyzeUiPhases(e2eSource) {
    const lines = e2eSource.split(/\r?\n/);
    const phases = [];
    let current = {
        index: 1,
        startLine: 0,
        endLine: 0,
        locators: [],
    };
    let lineNo = 0;
    for (const line of lines) {
        const trimmed = line.trim();
        // Hard split on explicit navigation
        if (/driver\.(get|navigate\(\)\.to)\s*\(/.test(trimmed)) {
            if (current.locators.length > 0 || phases.length > 0) {
                current.endLine = lineNo - 1;
                phases.push(current);
                current = {
                    index: current.index + 1,
                    startLine: lineNo,
                    endLine: lineNo,
                    locators: [],
                };
            }
            else {
                current.startLine = lineNo;
            }
        }
        const loc = extractLocator(trimmed);
        if (loc)
            current.locators.push(loc);
        lineNo++;
    }
    current.endLine = lineNo - 1;
    phases.push(current);
    // If there is only one phase, try a generic split for transition.
    return splitSinglePhaseOnTransition(phases, lines);
}
function extractLocator(line) {
    const idMatch = line.match(/By\.id\("([^"]+)"\)/);
    if (idMatch)
        return `id:${idMatch[1]}`;
    const nameMatch = line.match(/By\.name\("([^"]+)"\)/);
    if (nameMatch)
        return `name:${nameMatch[1]}`;
    const cssMatch = line.match(/By\.cssSelector\("([^"]+)"\)/);
    if (cssMatch)
        return `css:${cssMatch[1]}`;
    const xpathMatch = line.match(/By\.xpath\("([^"]+)"\)/);
    if (xpathMatch)
        return `xpath:${xpathMatch[1]}`;
    const linkTextMatch = line.match(/By\.linkText\("([^"]+)"\)/);
    if (linkTextMatch)
        return `linkText:${linkTextMatch[1]}`;
    const partialLinkTextMatch = line.match(/By\.partialLinkText\("([^"]+)"\)/);
    if (partialLinkTextMatch)
        return `partialLinkText:${partialLinkTextMatch[1]}`;
    const classNameMatch = line.match(/By\.className\("([^"]+)"\)/);
    if (classNameMatch)
        return `className:${classNameMatch[1]}`;
    return null;
}
function splitSinglePhaseOnTransition(phases, lines) {
    if (phases.length !== 1)
        return phases;
    // Candidates: lines with a “strong” click or submit-like
    const candidateIdx = [];
    for (let i = 0; i < lines.length; i++) {
        const t = lines[i].trim();
        const isClick = /\.click\s*\(\s*\)\s*;?/.test(t) ||
            /\bclick\(\)/i.test(t);
        const isSubmitLike = /(submit|save|create|continue|next|confirm)/i.test(t);
        // candidate = click; submit-like is just a “boost” but is not mandatory
        if (isClick) {
            candidateIdx.push(i);
            continue;
        }
        // fallback: if you don't find a click, but you find an explicit submit-like, consider it
        if (isSubmitLike && /By\.(id|name|cssSelector|xpath)\(/.test(t)) {
            candidateIdx.push(i);
        }
    }
    if (candidateIdx.length === 0)
        return phases;
    // Pre-extract locators by row to calculate before/after sets
    const locByLine = lines.map((l) => extractLocator(l.trim()));
    const minLocatorsPerSide = 2;
    const maxJaccardToSplit = 0.35; // lower = the two halves are more “different”
    let bestCut = -1;
    let bestScore = 1; // minimum jaccard
    for (const cut of candidateIdx) {
        const before = new Set();
        const after = new Set();
        for (let i = 0; i < locByLine.length; i++) {
            const loc = locByLine[i];
            if (!loc)
                continue;
            if (i <= cut)
                before.add(loc);
            else
                after.add(loc);
        }
        if (before.size < minLocatorsPerSide || after.size < minLocatorsPerSide)
            continue;
        const j = jaccard(before, after);
        if (j < bestScore) {
            bestScore = j;
            bestCut = cut;
        }
    }
    if (bestCut === -1)
        return phases;
    if (bestScore > maxJaccardToSplit)
        return phases;
    // Build two phases with consistent locators
    const beforeLocs = [];
    const afterLocs = [];
    for (let i = 0; i < locByLine.length; i++) {
        const loc = locByLine[i];
        if (!loc)
            continue;
        if (i <= bestCut)
            beforeLocs.push(loc);
        else
            afterLocs.push(loc);
    }
    // If there are no “real” locators after cutting, do not break
    if (afterLocs.length === 0)
        return phases;
    const phase = phases[0];
    return [
        {
            index: 1,
            startLine: phase.startLine,
            endLine: bestCut,
            locators: beforeLocs,
        },
        {
            index: 2,
            startLine: bestCut + 1,
            endLine: phase.endLine,
            locators: afterLocs,
        },
    ];
}
function jaccard(a, b) {
    const inter = new Set([...a].filter((x) => b.has(x)));
    const unionSize = a.size + b.size - inter.size;
    if (unionSize === 0)
        return 1;
    return inter.size / unionSize;
}
//# sourceMappingURL=e2ePhases.js.map