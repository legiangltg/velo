import { collapseQuotesInElement } from "./quoteCollapse";
import {
  collapseSignaturesInElement,
  toggleSignatureElement,
} from "./signatureCollapse";

describe("signatureCollapse", () => {
  const sigOpts = {
    showLabel: "Show signature",
    hideLabel: "Hide signature",
  };
  const quoteOpts = {
    showLabel: "Show quoted text",
    hideLabel: "Hide quoted text",
  };

  it("hides Gmail signature and absorbs preceding -- prefix by default, then toggles on click", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <div dir="ltr">
        <div>Hi Alice,</div>
        <div><br></div>
        -- <br>
        <div class="gmail_signature" data-smartmail="gmail_signature">
          <div>Bob Smith</div>
          <div>bob@example.com</div>
        </div>
      </div>
    `;

    const expandedIndices = new Set<number>();
    const count = collapseSignaturesInElement(root, { ...sigOpts, expandedIndices });

    expect(count).toBe(1);
    const toggle = root.querySelector<HTMLButtonElement>(".velo-signature-toggle")!;
    const content = root.querySelector<HTMLElement>(".velo-signature-content")!;

    expect(toggle).toBeTruthy();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("Show signature");
    expect(content.hidden).toBe(true);
    expect(content.textContent).toContain("--");
    expect(content.textContent).toContain("Bob Smith");

    // No orphan "--" left outside the signature container
    const clone = root.cloneNode(true) as HTMLElement;
    clone.querySelector(".velo-signature-container")?.remove();
    expect(clone.textContent?.trim()).toBe("Hi Alice,");

    // Show signature
    const shown = toggleSignatureElement(toggle, { ...sigOpts, expandedIndices });
    expect(shown).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toContain("Hide signature");
    expect(content.hidden).toBe(false);
    expect(expandedIndices.has(0)).toBe(true);

    // Hide signature again
    const hidden = toggleSignatureElement(toggle, { ...sigOpts, expandedIndices });
    expect(hidden).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(content.hidden).toBe(true);
    expect(expandedIndices.has(0)).toBe(false);
  });

  it("hides moz-signature, protonmail_signature_block, AppleMailSignature, and Velo legacy signature", () => {
    const cases = [
      `<p>Hi</p><div class="moz-signature">-- <br>Alice</div>`,
      `<p>Hi</p><div class="protonmail_signature_block"><div class="protonmail_signature_block-user">Alice</div></div>`,
      `<p>Hi</p><div class="AppleMailSignature"><p>Alice</p></div>`,
      `<p>Hi</p><div class="velo-signature" style="margin-top:16px;border-top:1px solid #e5e5e5;padding-top:12px"><p>Alice</p></div>`,
      `<p>Hi</p><div style="margin-top:16px;border-top:1px solid #e5e5e5;padding-top:12px"><p>Alice</p></div>`,
    ];

    for (const html of cases) {
      const root = document.createElement("div");
      root.innerHTML = html;
      const count = collapseSignaturesInElement(root, sigOpts);
      expect(count).toBe(1);
      expect(root.querySelector(".velo-signature-content")?.hidden).toBe(true);
      expect(root.querySelector(".velo-signature-content")?.textContent).toContain("Alice");
    }
  });

  it("does not collapse signatures inside already-collapsed quotes", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <p>Sounds good!</p>
      <div class="gmail_quote">
        <div class="gmail_attr">On Mon, Alice wrote:</div>
        <blockquote class="gmail_quote">
          <p>Old message</p>
          <div class="gmail_signature">Alice Signature</div>
        </blockquote>
      </div>
    `;

    collapseQuotesInElement(root, quoteOpts);
    const sigCount = collapseSignaturesInElement(root, sigOpts);

    expect(sigCount).toBe(0);
    expect(root.querySelectorAll(".velo-signature-toggle")).toHaveLength(0);
    expect(root.querySelectorAll(".velo-quote-toggle")).toHaveLength(1);
  });

  it("hides HTML -- delimiter signatures without explicit class and stops before quote container", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <div>
        <p>See you tomorrow.</p>
        <p>-- </p>
        <p>Bob Smith<br>Engineering</p>
        <p>On Mon, Alice wrote:</p>
        <blockquote><p>When do we meet?</p></blockquote>
      </div>
    `;

    collapseQuotesInElement(root, quoteOpts);
    const sigCount = collapseSignaturesInElement(root, sigOpts);

    expect(sigCount).toBe(1);
    const sigContent = root.querySelector<HTMLElement>(".velo-signature-content")!;
    expect(sigContent.hidden).toBe(true);
    expect(sigContent.textContent).toContain("Bob Smith");
    expect(sigContent.textContent).not.toContain("On Mon, Alice wrote:");
    expect(sigContent.textContent).not.toContain("When do we meet?");
    expect(root.querySelector(".velo-quote-content")?.hidden).toBe(true);
  });

  it("hides trailing mobile signature when body content precedes it", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <div>
        <p>Approved, go ahead.</p>
        <p>Sent from my iPhone</p>
      </div>
    `;

    const sigCount = collapseSignaturesInElement(root, sigOpts);
    expect(sigCount).toBe(1);
    expect(root.querySelector(".velo-signature-content")?.hidden).toBe(true);
    expect(root.querySelector(".velo-signature-content")?.textContent).toContain("Sent from my iPhone");
  });

  it("does not hide email when mobile signature is the only content", () => {
    const root = document.createElement("div");
    root.innerHTML = `<p>Sent from my iPhone</p>`;

    const sigCount = collapseSignaturesInElement(root, sigOpts);
    expect(sigCount).toBe(0);
  });

  it("restores expanded state via expandedIndices", () => {
    const root = document.createElement("div");
    root.innerHTML = `<p>Hi</p><div class="gmail_signature">Bob</div>`;

    const expandedIndices = new Set<number>([0]);
    collapseSignaturesInElement(root, { ...sigOpts, expandedIndices });

    const toggle = root.querySelector<HTMLButtonElement>(".velo-signature-toggle")!;
    const content = root.querySelector<HTMLElement>(".velo-signature-content")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(content.hidden).toBe(false);
  });

  it("hides corporate signature with Best Regards, contact fields, banner image, and legal disclaimer", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <div>
        <p>Em gửi anh thông tin hợp đồng ạ.</p>
        <p>Best Regards.</p>
        <p><br></p>
        <p>
          <strong>NGUYỄN TRẦN NAM PHƯƠNG - Hành chính nhân sự HCM</strong><br>
          CÔNG TY CỔ PHẦN DỊCH VỤ T-VAN HILO<br>
          Add: BH4, Block B, Tòa nhà Skycenter<br>
          Mobile/Viber/Zalo: 0387601101<br>
          Email: phuongntn@hilo.com.vn<br>
          Tax Code: 0106713804<br>
          Hotline: 1900 29 29 62<br>
          Website: www.hilo.com.vn
        </p>
        <p><img src="data:image/png;base64,AA==" alt="banner" /></p>
        <p><em>The information contained in this communication and attachment is confidential and is for the use of the intended recipient only.</em></p>
        <p><em>If you are not the intended recipient, please notify the sender and delete this communication.</em></p>
      </div>
    `;

    const sigCount = collapseSignaturesInElement(root, sigOpts);
    expect(sigCount).toBe(1);

    const content = root.querySelector<HTMLElement>(".velo-signature-content")!;
    expect(content.hidden).toBe(true);
    expect(content.textContent).toContain("NGUYỄN TRẦN NAM PHƯƠNG");
    expect(content.textContent).toContain("www.hilo.com.vn");
    expect(content.querySelector("img")).toBeTruthy();
    expect(content.textContent).toContain("intended recipient");

    const clone = root.cloneNode(true) as HTMLElement;
    clone.querySelector(".velo-signature-container")?.remove();
    expect(clone.textContent).toContain("Em gửi anh thông tin hợp đồng ạ.");
    expect(clone.textContent).toContain("Best Regards.");
    expect(clone.textContent).not.toContain("NGUYỄN TRẦN NAM PHƯƠNG");
  });

  it("hides corporate signature even without a sign-off line", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <div>
        <p>Anh kiểm tra file đính kèm giúp em nhé.</p>
        <p>NGUYỄN TRẦN NAM PHƯƠNG - Hành chính nhân sự HCM</p>
        <p>CÔNG TY CỔ PHẦN DỊCH VỤ T-VAN HILO</p>
        <p>Add: 5B Phổ Quang</p>
        <p>Hotline: 1900 29 29 62</p>
        <p>Email: phuongntn@hilo.com.vn</p>
      </div>
    `;

    const sigCount = collapseSignaturesInElement(root, sigOpts);
    expect(sigCount).toBe(1);
    const content = root.querySelector<HTMLElement>(".velo-signature-content")!;
    expect(content.hidden).toBe(true);
    expect(content.textContent).toContain("NGUYỄN TRẦN NAM PHƯƠNG");

    const clone = root.cloneNode(true) as HTMLElement;
    clone.querySelector(".velo-signature-container")?.remove();
    expect(clone.textContent?.trim()).toBe("Anh kiểm tra file đính kèm giúp em nhé.");
  });

  it("hides signature starting mid-element after <br> and absorbs following disclaimer paragraphs", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <div>
        <p>Please review.<br><br>Best Regards.<br><br>Bob Smith<br>Tel: 0901234567<br>Email: bob@example.com</p>
        <p>This email and any attachments are confidential.</p>
      </div>
    `;

    const sigCount = collapseSignaturesInElement(root, sigOpts);
    expect(sigCount).toBe(1);
    const content = root.querySelector<HTMLElement>(".velo-signature-content")!;
    expect(content.hidden).toBe(true);
    expect(content.textContent).toContain("Bob Smith");
    expect(content.textContent).toContain("confidential");

    const clone = root.cloneNode(true) as HTMLElement;
    clone.querySelector(".velo-signature-container")?.remove();
    expect(clone.textContent).toContain("Please review.");
    expect(clone.textContent).toContain("Best Regards.");
    expect(clone.textContent).not.toContain("Bob Smith");
  });

  it("hides 2-column table signature after sign-off", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <p>Here is the invoice.</p>
      <p>Trân trọng,</p>
      <table><tr><td><img src="data:image/png;base64,AA==" /></td><td>Alice<br>Tel: 0909999999</td></tr></table>
    `;

    const sigCount = collapseSignaturesInElement(root, sigOpts);
    expect(sigCount).toBe(1);
    expect(root.querySelector(".velo-signature-content table")).toBeTruthy();
  });

  it("does not falsely collapse Thanks + single short name or a postscript", () => {
    const shortRoot = document.createElement("div");
    shortRoot.innerHTML = `<p>Please check this.</p><p>Thanks,</p><p>John</p>`;
    expect(collapseSignaturesInElement(shortRoot, sigOpts)).toBe(0);

    const psRoot = document.createElement("div");
    psRoot.innerHTML = `<p>See you at 3pm.</p><p>Thanks,</p><p>John</p><p>P.S. Bring the deck.</p>`;
    expect(collapseSignaturesInElement(psRoot, sigOpts)).toBe(0);
  });

  it("recognizes data-velo-sig attribute and Outlook/Gmail prefixed signature classes", () => {
    const outlookRoot = document.createElement("div");
    outlookRoot.innerHTML = `<p>Hello</p><div data-velo-sig="1"><p>Outlook Sig</p></div>`;
    expect(collapseSignaturesInElement(outlookRoot, sigOpts)).toBe(1);

    const gmailPrefixedRoot = document.createElement("div");
    gmailPrefixedRoot.innerHTML = `<p>Hello</p><div class="m_12345_gmail_signature"><p>Prefixed</p></div>`;
    expect(collapseSignaturesInElement(gmailPrefixedRoot, sigOpts)).toBe(1);
  });

  it("does not misclassify a quote attribution line with email address after Best regards as a signature", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <div>
        <p>See you tomorrow.</p>
        <p>Best regards,</p>
        <p>On Mon, Alice &lt;alice@example.com&gt; wrote:</p>
        <blockquote><p>When?</p></blockquote>
      </div>
    `;

    collapseQuotesInElement(root, quoteOpts);
    const sigCount = collapseSignaturesInElement(root, sigOpts);
    expect(sigCount).toBe(0);
    expect(root.querySelectorAll(".velo-quote-toggle")).toHaveLength(1);
  });
});
