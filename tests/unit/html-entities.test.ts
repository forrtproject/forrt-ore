import {describe, expect, it} from "vitest";
import {decodeHtmlEntities} from "../../src/shared/html-entities";
import {commentHtmlToMarkdown} from "../../src/shared/pubpeer-comments";
import {renderCommentMarkdown} from "../../src/content-general/pubpeer-comments-view";

describe("decodeHtmlEntities", () => {
    it("decodes the uppercase legacy names HTML allows, and keeps case elsewhere", () => {
        expect(decodeHtmlEntities("&LT;b&GT; &AMP; &QUOT;x&QUOT; &COPY; &REG;")).toBe("<b> & \"x\" © ®");
        expect(decodeHtmlEntities("&Alpha; &alpha; &ALPHA;")).toBe("Α α &ALPHA;");
    });

    it("reads C1 references as windows-1252, as browsers do", () => {
        expect(decodeHtmlEntities("&#150; &#151; &#x93;x&#x94; &#128;")).toBe("– — “x” €");
        expect(decodeHtmlEntities("&#129; &#x9D;")).toBe("&#129; &#x9D;");
    });

    it("turns whitespace references into a space unless the text is preformatted", () => {
        expect(decodeHtmlEntities("a&#10;b&#9;c&#13;d")).toBe("a b c d");
        expect(decodeHtmlEntities("a&#10;b&#9;c", true)).toBe("a\nb\tc");
    });

    it("leaves other control characters and invalid code points as written", () => {
        expect(decodeHtmlEntities("&#0; &#1; &#x7F; &#xD800; &#x110000;")).toBe("&#0; &#1; &#x7F; &#xD800; &#x110000;");
    });
});

describe("imported comment references", () => {
    it("cannot start a list or heading through a newline reference", () => {
        const rendered = renderCommentMarkdown(commentHtmlToMarkdown("<p>intro&#10;- item&#10;# Heading</p>"));
        expect(rendered.querySelector("ul, li")).toBeNull();
        expect(rendered.textContent).toBe("intro - item # Heading");
    });

    it("decodes uppercase references and newlines inside preformatted code", () => {
        const pre = renderCommentMarkdown(commentHtmlToMarkdown("<pre>a &LT; b&#10;c &AMP;&AMP; d</pre>")).querySelector("pre");
        expect(pre?.textContent).toBe("a < b\nc && d");
    });
});
