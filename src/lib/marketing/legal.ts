/**
 * Privacy Policy and Terms of Service for codustry.com, EN + TH.
 *
 * Written against what this site actually does (see the inventory in the
 * PR that added this file): contact form → D1 + email notification, a
 * consent cookie, a locale cookie, opt-in page-view counts, opt-in
 * Cloudflare Web Analytics, staff-only admin sessions, careers links to
 * the Tonbab People job board, and Cloudflare hosting. Thai law (PDPA
 * B.E. 2562) is the baseline; GDPR-style rights are honoured too.
 *
 * Products (Tonbab, REDBLU, AutoScale…) and client engagements have
 * their own terms and data agreements; these documents say so.
 */
import type { Locale } from "$lib/server/content/types";

export type LegalBlock = string | { ul: string[] };

export interface LegalSection {
  id: string;
  title: string;
  body: LegalBlock[];
}

export interface LegalDoc {
  title: string;
  kicker: string;
  updatedLabel: string;
  updated: string;
  intro: string[];
  tocLabel: string;
  sections: LegalSection[];
  seoDescription: string;
}

export const LEGAL_UPDATED_ISO = "2026-12-18";

const ENTITY_EN = "Codustry (Thailand) Co., Ltd.";
const ENTITY_TH = "บริษัท โคดัสทรี (ประเทศไทย) จำกัด";
const ADDRESS_EN =
  "75 Moo 3, Bangkru, Phra Pradaeng, Samut Prakan 10130, Thailand";
const ADDRESS_TH =
  "75 หมู่ 3 ตำบลบางครุ อำเภอพระประแดง จังหวัดสมุทรปราการ 10130";
const EMAIL = "hello@codustry.com";
const PHONE = "+66 2 873 4448";

export const legalLinks = (locale: Locale) =>
  locale === "th"
    ? { privacy: "นโยบายความเป็นส่วนตัว", terms: "ข้อกำหนดการใช้งาน" }
    : { privacy: "Privacy Policy", terms: "Terms of Service" };

// ───────────────────────────── Privacy (EN) ─────────────────────────────

const PRIVACY_EN: LegalDoc = {
  title: "Privacy Policy",
  kicker: "Legal",
  updatedLabel: "Last updated",
  updated: "18 December 2026",
  tocLabel: "On this page",
  seoDescription:
    "How Codustry collects, uses and protects personal data on codustry.com, and your rights under Thailand's PDPA.",
  intro: [
    `This Privacy Policy explains how ${ENTITY_EN} ("Codustry", "we", "us") collects, uses, discloses and protects personal data when you visit codustry.com, contact us, or apply for a job with us. It is written to meet Thailand's Personal Data Protection Act B.E. 2562 (2019) ("PDPA"), and we extend the same rights to visitors from other countries, including those covered by the EU and UK GDPR.`,
    "We have tried to keep it short and specific to what this website actually does. If anything is unclear, email us and a person will answer.",
  ],
  sections: [
    {
      id: "who-we-are",
      title: "1. Who we are",
      body: [
        `${ENTITY_EN} is the data controller for personal data collected through this website. Registered address: ${ADDRESS_EN}.`,
        `Contact for anything privacy-related, including exercising your rights: ${EMAIL} (subject line "Privacy"), or ${PHONE}.`,
      ],
    },
    {
      id: "scope",
      title: "2. What this policy covers",
      body: [
        "This policy covers codustry.com and the ways you reach us through it: the contact form, email, phone, and our careers page.",
        "It does not cover our software products or the work we do for clients. Tonbab ERP, REDBLU, AutoScale and our other products have their own terms and privacy notices. When we build or run systems for a client, the client usually decides how that data is used and we process it on their behalf under a written agreement. Those agreements, not this policy, govern that data.",
      ],
    },
    {
      id: "data-we-collect",
      title: "3. Personal data we collect",
      body: [
        "We collect only what we need:",
        {
          ul: [
            "Contact form: your name, email address and the message you write, plus the date and time you sent it. If you include other details (company, phone, project information), we receive those too.",
            "Emails and calls: your name, contact details, and what you tell us when you email or call us directly.",
            "Abuse protection: a one-way hash of your IP address, used to rate-limit form submissions and stop spam. We do not store your raw IP address with your message.",
            "Cookie choices: whether you accepted or declined optional cookies, stored in a cookie on your device.",
            "Language preference: whether you chose English or Thai, stored in a cookie on your device.",
            "Usage statistics, only if you opt in: anonymous daily counts of which pages were viewed, and, if enabled, Cloudflare Web Analytics, which measures page performance without cookies or cross-site tracking.",
            "Job applications: job listings on our careers page link to our recruiting system (Tonbab People). When you apply there, we receive the information you submit, such as your CV, contact details and answers to application questions.",
            "Website staff accounts: for Codustry staff who sign in to manage this website, we keep their name, email, a hashed password and session records.",
          ],
        },
        "We do not knowingly collect sensitive personal data (such as health, religion or biometric data) through this website, and we ask you not to send it to us. We do not knowingly collect data from children under 20 without the consent of a parent or guardian, as the PDPA requires.",
      ],
    },
    {
      id: "purposes",
      title: "4. Why we use it, and our legal basis",
      body: [
        "Under the PDPA every use of personal data needs a lawful basis. Ours are:",
        {
          ul: [
            "To reply to your enquiry and discuss a possible project: steps taken at your request before entering into a contract (PDPA s.24(3)), and our legitimate interest in answering business enquiries (s.24(5)).",
            "To deliver services after we agree to work together: performance of a contract (s.24(3)).",
            "To keep the website secure and prevent spam or abuse: legitimate interests (s.24(5)).",
            "To remember your cookie and language choices: legitimate interests and providing the service you asked for. These cookies are strictly necessary.",
            "To measure how the website is used: your consent (s.19), which you can withdraw at any time.",
            "To assess job applications: steps before entering into an employment contract (s.24(3)) and legitimate interests (s.24(5)).",
            "To meet legal, tax and accounting obligations, and to establish or defend legal claims: legal obligation (s.24(6)) and legitimate interests (s.24(5)).",
          ],
        },
        "We will not use your data for a new, unrelated purpose without telling you first and, where the law requires, asking for your consent. We do not sell personal data, and we do not use it for automated decisions that significantly affect you.",
      ],
    },
    {
      id: "marketing",
      title: "5. Marketing",
      body: [
        "We do not add people who contact us to marketing lists. If we ever send you news about our work, it will be because you asked us to, and every message will let you unsubscribe in one step.",
      ],
    },
    {
      id: "cookies",
      title: "6. Cookies",
      body: [
        "This website uses very few cookies, and nothing for advertising or cross-site tracking:",
        {
          ul: [
            "khaopad_consent: strictly necessary. Remembers your cookie choices. Kept for 1 year.",
            "PARAGLIDE_LOCALE: strictly necessary. Remembers your language. Kept until you clear it or switch language.",
            "Session cookie: strictly necessary, and set only for Codustry staff who sign in to manage the site. Expires when the session ends.",
            "Analytics: optional and off until you opt in. Our own page-view counter sets no cookie. Cloudflare Web Analytics, if enabled, is cookieless.",
          ],
        },
        "You can change your choice at any time with the cookie settings link or banner, or by clearing cookies in your browser. Blocking strictly necessary cookies may break parts of the site.",
      ],
    },
    {
      id: "sharing",
      title: "7. Who we share it with",
      body: [
        "We share personal data only with service providers that help us run this website and our business. They may use it only to provide their service to us, under contracts that require them to protect it:",
        {
          ul: [
            "Cloudflare, Inc.: website hosting, database, storage, content delivery, security and optional cookieless analytics.",
            "Resend: delivering contact-form notification emails to our team.",
            "Our email and office productivity provider: receiving and replying to your emails.",
            "Tonbab People (operated by Codustry): our recruiting system for job applications.",
            "Professional advisers (lawyers, accountants, auditors), when needed and under confidentiality.",
          ],
        },
        "We may also disclose data when the law requires it, for example to a court, regulator or government authority, or to protect our rights, our staff or the public. If Codustry is involved in a merger or sale of a business, personal data may be transferred as part of it, and this policy will continue to protect it.",
      ],
    },
    {
      id: "international",
      title: "8. International transfers",
      body: [
        "Some of our providers, including Cloudflare and Resend, process data on servers outside Thailand, for example in Singapore, the European Union or the United States. When data leaves Thailand we rely on the safeguards the PDPA allows (sections 28 and 29), such as the provider's contractual data-protection commitments and standard contractual clauses, or the transfer being needed to answer your request.",
      ],
    },
    {
      id: "retention",
      title: "9. How long we keep it",
      body: [
        {
          ul: [
            "Enquiries that do not turn into a project: up to 2 years after our last contact, then deleted.",
            "Client and contract records: for the life of the relationship plus the period Thai law requires for accounting and tax records (generally 5 to 10 years).",
            "Job applications: up to 1 year after the hiring decision, so we can consider you for similar roles, unless you ask us to delete them sooner. If you are hired, your application becomes part of your employment record.",
            "IP hashes used for abuse protection: kept briefly, only as long as needed for rate limiting.",
            "Anonymous page-view counts: these contain no personal data and may be kept indefinitely.",
          ],
        },
        "When we no longer need data, we delete it or make it anonymous.",
      ],
    },
    {
      id: "security",
      title: "10. How we protect it",
      body: [
        "We use appropriate technical and organisational measures for the risk involved: encryption in transit (HTTPS) across the whole site, access limited to staff who need it, hashed passwords and IP addresses, rate limiting, and infrastructure from a provider with strong security certifications. No system is perfectly secure. If a breach is likely to put your rights at risk, we will notify the Office of the Personal Data Protection Committee within 72 hours of becoming aware of it, and notify you without undue delay where the PDPA requires.",
      ],
    },
    {
      id: "your-rights",
      title: "11. Your rights",
      body: [
        "Under the PDPA (sections 19 and 30 to 36), and similar laws where they apply, you can:",
        {
          ul: [
            "withdraw consent at any time, without affecting what we did before;",
            "access your data and get a copy, and ask how we obtained it;",
            "receive your data in a commonly used electronic format, or have it sent to another controller (data portability);",
            "object to processing based on legitimate interests or for direct marketing;",
            "ask us to delete or anonymise your data;",
            "ask us to restrict how we use it;",
            "ask us to correct inaccurate or incomplete data;",
            "complain to the Office of the Personal Data Protection Committee (PDPC), www.pdpc.or.th, or to your local data protection authority.",
          ],
        },
        `To use any of these rights, email ${EMAIL}. We may need to confirm your identity first. We will reply within 30 days. Some rights have legal limits, and if we cannot fully meet a request we will explain why.`,
      ],
    },
    {
      id: "third-party-links",
      title: "12. Links to other sites",
      body: [
        "Our website links to other sites, such as our product sites, LinkedIn, Facebook and GitHub. Their own privacy policies apply when you visit them, and we are not responsible for how they handle your data.",
      ],
    },
    {
      id: "changes",
      title: "13. Changes to this policy",
      body: [
        "We may update this policy when our practices or the law change. We will change the date at the top, and if the change is significant we will make it clearly visible on this website.",
      ],
    },
    {
      id: "contact",
      title: "14. Contact us",
      body: [`${ENTITY_EN}`, ADDRESS_EN, `Email: ${EMAIL}`, `Phone: ${PHONE}`],
    },
  ],
};

// ───────────────────────────── Privacy (TH) ─────────────────────────────

const PRIVACY_TH: LegalDoc = {
  title: "นโยบายความเป็นส่วนตัว",
  kicker: "กฎหมาย",
  updatedLabel: "ปรับปรุงล่าสุด",
  updated: "18 ธันวาคม 2569",
  tocLabel: "ในหน้านี้",
  seoDescription:
    "วิธีที่โคดัสทรีเก็บรวบรวม ใช้ และคุ้มครองข้อมูลส่วนบุคคลบน codustry.com และสิทธิของคุณตาม พ.ร.บ. คุ้มครองข้อมูลส่วนบุคคล",
  intro: [
    `นโยบายความเป็นส่วนตัวนี้อธิบายวิธีที่${ENTITY_TH} ("โคดัสทรี" หรือ "เรา") เก็บรวบรวม ใช้ เปิดเผย และคุ้มครองข้อมูลส่วนบุคคลของคุณ เมื่อคุณเข้าชม codustry.com ติดต่อเรา หรือสมัครงานกับเรา จัดทำขึ้นตามพระราชบัญญัติคุ้มครองข้อมูลส่วนบุคคล พ.ศ. 2562 ("PDPA") และเราให้สิทธิเดียวกันนี้แก่ผู้เข้าชมจากประเทศอื่น รวมถึงผู้ที่อยู่ภายใต้ GDPR ของสหภาพยุโรปและสหราชอาณาจักร`,
    "เราตั้งใจเขียนให้สั้นและตรงกับสิ่งที่เว็บไซต์นี้ทำจริง หากมีส่วนใดไม่ชัดเจน อีเมลหาเราได้ แล้วจะมีคนตอบกลับ",
  ],
  sections: [
    {
      id: "who-we-are",
      title: "1. เราคือใคร",
      body: [
        `${ENTITY_TH} เป็นผู้ควบคุมข้อมูลส่วนบุคคลที่เก็บรวบรวมผ่านเว็บไซต์นี้ ที่อยู่จดทะเบียน: ${ADDRESS_TH}`,
        `ติดต่อเรื่องความเป็นส่วนตัวและการใช้สิทธิของคุณ: ${EMAIL} (หัวเรื่อง "Privacy") หรือโทร ${PHONE}`,
      ],
    },
    {
      id: "scope",
      title: "2. ขอบเขตของนโยบายนี้",
      body: [
        "นโยบายนี้ครอบคลุม codustry.com และช่องทางที่คุณติดต่อเราผ่านเว็บไซต์ ได้แก่ แบบฟอร์มติดต่อ อีเมล โทรศัพท์ และหน้าร่วมงานกับเรา",
        "นโยบายนี้ไม่ครอบคลุมซอฟต์แวร์ผลิตภัณฑ์หรืองานที่เราทำให้ลูกค้า Tonbab ERP, REDBLU, AutoScale และผลิตภัณฑ์อื่นของเรามีข้อกำหนดและประกาศความเป็นส่วนตัวของตนเอง เมื่อเราพัฒนาหรือดูแลระบบให้ลูกค้า โดยทั่วไปลูกค้าเป็นผู้กำหนดการใช้ข้อมูล และเราประมวลผลข้อมูลแทนลูกค้าตามสัญญาเป็นลายลักษณ์อักษร ข้อมูลเหล่านั้นอยู่ภายใต้สัญญาดังกล่าว ไม่ใช่นโยบายนี้",
      ],
    },
    {
      id: "data-we-collect",
      title: "3. ข้อมูลส่วนบุคคลที่เราเก็บรวบรวม",
      body: [
        "เราเก็บเฉพาะข้อมูลที่จำเป็น:",
        {
          ul: [
            "แบบฟอร์มติดต่อ: ชื่อ อีเมล และข้อความที่คุณเขียน พร้อมวันและเวลาที่ส่ง หากคุณใส่ข้อมูลอื่น (บริษัท เบอร์โทร รายละเอียดโครงการ) เราก็จะได้รับข้อมูลนั้นด้วย",
            "อีเมลและโทรศัพท์: ชื่อ ข้อมูลติดต่อ และสิ่งที่คุณแจ้งเมื่ออีเมลหรือโทรหาเราโดยตรง",
            "การป้องกันการใช้งานในทางที่ผิด: ค่าแฮชทางเดียวของหมายเลข IP เพื่อจำกัดอัตราการส่งแบบฟอร์มและป้องกันสแปม เราไม่จัดเก็บหมายเลข IP จริงไว้กับข้อความของคุณ",
            "ตัวเลือกคุกกี้: คุณยอมรับหรือปฏิเสธคุกกี้ที่ไม่จำเป็นหรือไม่ จัดเก็บในคุกกี้บนอุปกรณ์ของคุณ",
            "ภาษาที่เลือก: ภาษาไทยหรืออังกฤษ จัดเก็บในคุกกี้บนอุปกรณ์ของคุณ",
            "สถิติการใช้งาน เฉพาะเมื่อคุณยินยอม: จำนวนการเข้าชมแต่ละหน้ารายวันแบบไม่ระบุตัวตน และ Cloudflare Web Analytics (หากเปิดใช้) ซึ่งวัดประสิทธิภาพหน้าเว็บโดยไม่ใช้คุกกี้และไม่ติดตามข้ามเว็บไซต์",
            "การสมัครงาน: ประกาศงานในหน้าร่วมงานกับเราลิงก์ไปยังระบบสรรหาบุคลากรของเรา (Tonbab People) เมื่อคุณสมัคร เราจะได้รับข้อมูลที่คุณส่ง เช่น ประวัติย่อ ข้อมูลติดต่อ และคำตอบในใบสมัคร",
            "บัญชีพนักงานของเว็บไซต์: สำหรับพนักงานโคดัสทรีที่เข้าสู่ระบบเพื่อจัดการเว็บไซต์ เราเก็บชื่อ อีเมล รหัสผ่านที่ผ่านการแฮช และบันทึกเซสชัน",
          ],
        },
        "เราไม่ได้ตั้งใจเก็บข้อมูลส่วนบุคคลที่มีความอ่อนไหว (เช่น ข้อมูลสุขภาพ ศาสนา หรือข้อมูลชีวภาพ) ผ่านเว็บไซต์นี้ และขอให้คุณไม่ส่งข้อมูลดังกล่าวมาให้เรา เราไม่ได้ตั้งใจเก็บข้อมูลของผู้เยาว์อายุต่ำกว่า 20 ปีโดยไม่ได้รับความยินยอมจากผู้ใช้อำนาจปกครองตามที่ PDPA กำหนด",
      ],
    },
    {
      id: "purposes",
      title: "4. วัตถุประสงค์และฐานทางกฎหมาย",
      body: [
        "ตาม PDPA การใช้ข้อมูลส่วนบุคคลทุกครั้งต้องมีฐานทางกฎหมาย ฐานที่เราใช้ ได้แก่:",
        {
          ul: [
            "ตอบคำถามและหารือโครงการที่อาจเกิดขึ้น: เพื่อดำเนินการตามคำขอของคุณก่อนเข้าทำสัญญา (มาตรา 24(3)) และประโยชน์โดยชอบด้วยกฎหมายในการตอบคำถามทางธุรกิจ (มาตรา 24(5))",
            "ให้บริการหลังตกลงทำงานร่วมกัน: เพื่อปฏิบัติตามสัญญา (มาตรา 24(3))",
            "รักษาความปลอดภัยของเว็บไซต์และป้องกันสแปมหรือการใช้งานในทางที่ผิด: ประโยชน์โดยชอบด้วยกฎหมาย (มาตรา 24(5))",
            "จดจำตัวเลือกคุกกี้และภาษาของคุณ: ประโยชน์โดยชอบด้วยกฎหมายและการให้บริการตามที่คุณขอ คุกกี้เหล่านี้จำเป็นอย่างยิ่ง",
            "วัดการใช้งานเว็บไซต์: ความยินยอมของคุณ (มาตรา 19) ซึ่งถอนได้ทุกเมื่อ",
            "พิจารณาใบสมัครงาน: เพื่อดำเนินการก่อนเข้าทำสัญญาจ้าง (มาตรา 24(3)) และประโยชน์โดยชอบด้วยกฎหมาย (มาตรา 24(5))",
            "ปฏิบัติตามกฎหมาย ภาษี และบัญชี และเพื่อก่อตั้งหรือต่อสู้สิทธิเรียกร้องตามกฎหมาย: หน้าที่ตามกฎหมาย (มาตรา 24(6)) และประโยชน์โดยชอบด้วยกฎหมาย (มาตรา 24(5))",
          ],
        },
        "เราจะไม่ใช้ข้อมูลของคุณเพื่อวัตถุประสงค์ใหม่ที่ไม่เกี่ยวข้องโดยไม่แจ้งให้ทราบก่อน และขอความยินยอมในกรณีที่กฎหมายกำหนด เราไม่ขายข้อมูลส่วนบุคคล และไม่ใช้ข้อมูลเพื่อการตัดสินใจโดยอัตโนมัติที่ส่งผลกระทบต่อคุณอย่างมีนัยสำคัญ",
      ],
    },
    {
      id: "marketing",
      title: "5. การตลาด",
      body: [
        "เราไม่นำผู้ที่ติดต่อเราเข้ารายชื่อเพื่อการตลาด หากเราส่งข่าวสารเกี่ยวกับงานของเรา จะเป็นเพราะคุณขอรับเอง และทุกข้อความจะมีวิธียกเลิกการรับได้ในขั้นตอนเดียว",
      ],
    },
    {
      id: "cookies",
      title: "6. คุกกี้",
      body: [
        "เว็บไซต์นี้ใช้คุกกี้น้อยมาก และไม่มีคุกกี้เพื่อการโฆษณาหรือการติดตามข้ามเว็บไซต์:",
        {
          ul: [
            "khaopad_consent: จำเป็นอย่างยิ่ง จดจำตัวเลือกคุกกี้ของคุณ เก็บไว้ 1 ปี",
            "PARAGLIDE_LOCALE: จำเป็นอย่างยิ่ง จดจำภาษาของคุณ เก็บไว้จนกว่าคุณจะลบหรือเปลี่ยนภาษา",
            "คุกกี้เซสชัน: จำเป็นอย่างยิ่ง และตั้งค่าเฉพาะพนักงานโคดัสทรีที่เข้าสู่ระบบเพื่อจัดการเว็บไซต์ หมดอายุเมื่อเซสชันสิ้นสุด",
            "การวิเคราะห์: ไม่บังคับ และปิดไว้จนกว่าคุณจะยินยอม ตัวนับการเข้าชมของเราไม่ตั้งค่าคุกกี้ และ Cloudflare Web Analytics (หากเปิดใช้) ไม่ใช้คุกกี้",
          ],
        },
        "คุณเปลี่ยนตัวเลือกได้ทุกเมื่อผ่านแบนเนอร์หรือลิงก์ตั้งค่าคุกกี้ หรือลบคุกกี้ในเบราว์เซอร์ การบล็อกคุกกี้ที่จำเป็นอย่างยิ่งอาจทำให้บางส่วนของเว็บไซต์ทำงานไม่ได้",
      ],
    },
    {
      id: "sharing",
      title: "7. การเปิดเผยข้อมูล",
      body: [
        "เราเปิดเผยข้อมูลส่วนบุคคลเฉพาะกับผู้ให้บริการที่ช่วยเราดำเนินงานเว็บไซต์และธุรกิจ ซึ่งใช้ข้อมูลได้เพื่อให้บริการแก่เราเท่านั้น ภายใต้สัญญาที่กำหนดให้ต้องคุ้มครองข้อมูล:",
        {
          ul: [
            "Cloudflare, Inc.: โฮสติ้งเว็บไซต์ ฐานข้อมูล พื้นที่จัดเก็บ การส่งเนื้อหา ความปลอดภัย และการวิเคราะห์แบบไม่ใช้คุกกี้ (ไม่บังคับ)",
            "Resend: ส่งอีเมลแจ้งเตือนจากแบบฟอร์มติดต่อถึงทีมของเรา",
            "ผู้ให้บริการอีเมลและเครื่องมือสำนักงานของเรา: รับและตอบอีเมลของคุณ",
            "Tonbab People (ดำเนินการโดยโคดัสทรี): ระบบสรรหาบุคลากรสำหรับใบสมัครงาน",
            "ที่ปรึกษาวิชาชีพ (ทนายความ ผู้ทำบัญชี ผู้สอบบัญชี) เมื่อจำเป็นและภายใต้การรักษาความลับ",
          ],
        },
        "เราอาจเปิดเผยข้อมูลเมื่อกฎหมายกำหนด เช่น ต่อศาล หน่วยงานกำกับดูแล หรือหน่วยงานรัฐ หรือเพื่อปกป้องสิทธิของเรา พนักงาน หรือสาธารณะ หากโคดัสทรีมีการควบรวมหรือขายกิจการ ข้อมูลส่วนบุคคลอาจถูกโอนไปเป็นส่วนหนึ่งของธุรกรรมนั้น และยังคงได้รับความคุ้มครองตามนโยบายนี้",
      ],
    },
    {
      id: "international",
      title: "8. การส่งข้อมูลไปต่างประเทศ",
      body: [
        "ผู้ให้บริการบางรายของเรา รวมถึง Cloudflare และ Resend ประมวลผลข้อมูลบนเซิร์ฟเวอร์นอกประเทศไทย เช่น สิงคโปร์ สหภาพยุโรป หรือสหรัฐอเมริกา เมื่อข้อมูลถูกส่งออกนอกประเทศไทย เราอาศัยมาตรการคุ้มครองที่ PDPA อนุญาต (มาตรา 28 และ 29) เช่น ข้อผูกพันด้านการคุ้มครองข้อมูลตามสัญญาของผู้ให้บริการและข้อสัญญามาตรฐาน หรือการส่งข้อมูลที่จำเป็นเพื่อดำเนินการตามคำขอของคุณ",
      ],
    },
    {
      id: "retention",
      title: "9. ระยะเวลาการเก็บรักษา",
      body: [
        {
          ul: [
            "คำถามที่ไม่ได้นำไปสู่โครงการ: สูงสุด 2 ปีหลังการติดต่อครั้งล่าสุด แล้วลบ",
            "ข้อมูลลูกค้าและสัญญา: ตลอดระยะเวลาความสัมพันธ์ บวกระยะเวลาที่กฎหมายไทยกำหนดสำหรับเอกสารบัญชีและภาษี (โดยทั่วไป 5 ถึง 10 ปี)",
            "ใบสมัครงาน: สูงสุด 1 ปีหลังการตัดสินใจจ้าง เพื่อพิจารณาคุณสำหรับตำแหน่งที่คล้ายกัน เว้นแต่คุณขอให้ลบก่อน หากได้รับการจ้าง ใบสมัครจะเป็นส่วนหนึ่งของประวัติการจ้างงาน",
            "ค่าแฮช IP เพื่อป้องกันการใช้งานในทางที่ผิด: เก็บไว้ช่วงสั้น ๆ เท่าที่จำเป็นสำหรับการจำกัดอัตรา",
            "จำนวนการเข้าชมแบบไม่ระบุตัวตน: ไม่มีข้อมูลส่วนบุคคล และอาจเก็บไว้โดยไม่มีกำหนด",
          ],
        },
        "เมื่อไม่จำเป็นต้องใช้ข้อมูลแล้ว เราจะลบหรือทำให้ไม่สามารถระบุตัวตนได้",
      ],
    },
    {
      id: "security",
      title: "10. การรักษาความปลอดภัย",
      body: [
        "เราใช้มาตรการทางเทคนิคและการบริหารจัดการที่เหมาะสมกับความเสี่ยง ได้แก่ การเข้ารหัสระหว่างส่ง (HTTPS) ทั่วทั้งเว็บไซต์ การจำกัดการเข้าถึงเฉพาะพนักงานที่จำเป็น การแฮชรหัสผ่านและหมายเลข IP การจำกัดอัตรา และโครงสร้างพื้นฐานจากผู้ให้บริการที่มีมาตรฐานความปลอดภัยสูง ไม่มีระบบใดปลอดภัยสมบูรณ์ หากเกิดการละเมิดข้อมูลที่มีความเสี่ยงต่อสิทธิของคุณ เราจะแจ้งสำนักงานคณะกรรมการคุ้มครองข้อมูลส่วนบุคคลภายใน 72 ชั่วโมงนับแต่ทราบเหตุ และแจ้งคุณโดยไม่ชักช้าในกรณีที่ PDPA กำหนด",
      ],
    },
    {
      id: "your-rights",
      title: "11. สิทธิของคุณ",
      body: [
        "ตาม PDPA (มาตรา 19 และ 30 ถึง 36) และกฎหมายที่คล้ายกันในกรณีที่ใช้บังคับ คุณมีสิทธิ:",
        {
          ul: [
            "ถอนความยินยอมได้ทุกเมื่อ โดยไม่กระทบสิ่งที่ดำเนินการไปก่อนหน้า",
            "เข้าถึงและขอรับสำเนาข้อมูลของคุณ และขอให้เปิดเผยที่มาของข้อมูล",
            "รับข้อมูลในรูปแบบอิเล็กทรอนิกส์ที่ใช้ทั่วไป หรือให้ส่งไปยังผู้ควบคุมข้อมูลรายอื่น (สิทธิในการโอนย้ายข้อมูล)",
            "คัดค้านการประมวลผลที่อาศัยประโยชน์โดยชอบด้วยกฎหมายหรือเพื่อการตลาดแบบตรง",
            "ขอให้ลบหรือทำลายข้อมูล หรือทำให้ไม่สามารถระบุตัวตนได้",
            "ขอให้ระงับการใช้ข้อมูล",
            "ขอให้แก้ไขข้อมูลที่ไม่ถูกต้องหรือไม่สมบูรณ์",
            "ร้องเรียนต่อสำนักงานคณะกรรมการคุ้มครองข้อมูลส่วนบุคคล (สคส.) www.pdpc.or.th หรือหน่วยงานคุ้มครองข้อมูลในประเทศของคุณ",
          ],
        },
        `หากต้องการใช้สิทธิ อีเมลมาที่ ${EMAIL} เราอาจต้องยืนยันตัวตนของคุณก่อน และจะตอบกลับภายใน 30 วัน สิทธิบางประการมีข้อจำกัดตามกฎหมาย หากเราไม่สามารถดำเนินการตามคำขอได้ทั้งหมด เราจะแจ้งเหตุผล`,
      ],
    },
    {
      id: "third-party-links",
      title: "12. ลิงก์ไปยังเว็บไซต์อื่น",
      body: [
        "เว็บไซต์ของเรามีลิงก์ไปยังเว็บไซต์อื่น เช่น เว็บไซต์ผลิตภัณฑ์ของเรา LinkedIn, Facebook และ GitHub นโยบายความเป็นส่วนตัวของเว็บไซต์นั้นจะมีผลเมื่อคุณเข้าชม และเราไม่รับผิดชอบต่อวิธีที่เว็บไซต์เหล่านั้นจัดการข้อมูลของคุณ",
      ],
    },
    {
      id: "changes",
      title: "13. การเปลี่ยนแปลงนโยบาย",
      body: [
        "เราอาจปรับปรุงนโยบายนี้เมื่อแนวปฏิบัติหรือกฎหมายเปลี่ยนแปลง โดยจะแก้ไขวันที่ด้านบน และหากเป็นการเปลี่ยนแปลงสำคัญ เราจะแจ้งให้เห็นชัดเจนบนเว็บไซต์นี้",
      ],
    },
    {
      id: "contact",
      title: "14. ติดต่อเรา",
      body: [ENTITY_TH, ADDRESS_TH, `อีเมล: ${EMAIL}`, `โทร: ${PHONE}`],
    },
  ],
};

// ───────────────────────────── Terms (EN) ─────────────────────────────

const TERMS_EN: LegalDoc = {
  title: "Terms of Service",
  kicker: "Legal",
  updatedLabel: "Last updated",
  updated: "18 December 2026",
  tocLabel: "On this page",
  seoDescription:
    "The terms that apply when you use codustry.com, the website of Codustry (Thailand) Co., Ltd.",
  intro: [
    `These Terms of Service ("Terms") apply to your use of codustry.com and its pages (the "Website"), operated by ${ENTITY_EN} ("Codustry", "we", "us"). By using the Website you agree to these Terms. If you do not agree, please do not use it.`,
  ],
  sections: [
    {
      id: "about",
      title: "1. About the Website",
      body: [
        "The Website tells you about Codustry, our products and our engineering services, and lets you contact us and apply for jobs. It is information, not an offer. Nothing on the Website creates a contract to supply products or services.",
      ],
    },
    {
      id: "products-and-services",
      title: "2. Our products and client work",
      body: [
        "Our software products (including Tonbab ERP, REDBLU and AutoScale) are provided under their own terms, which you accept when you sign up for or buy them. Engineering, AI and integration projects are provided under a separate written agreement, such as a quotation, master services agreement or statement of work. If those terms conflict with these Terms, those terms prevail for that product or project.",
        "Descriptions, capabilities, figures, screenshots and demonstrations on the Website are illustrative. Results depend on each site, process and dataset, and specifications can change. The interactive AI demo on the homepage is a simulation for illustration only. It does not use real camera data, and it does not represent the accuracy of any deployed system.",
      ],
    },
    {
      id: "acceptable-use",
      title: "3. Acceptable use",
      body: [
        "When using the Website you agree not to:",
        {
          ul: [
            "break any applicable law, including Thailand's Computer Crime Act;",
            "try to gain unauthorised access to the Website, its servers or its data, or test its security without our written permission;",
            "interfere with the Website's operation, for example with malware, denial-of-service attacks or excessive automated requests;",
            "scrape or copy the Website's content at scale, or use it to train machine-learning models, without our written permission;",
            "send spam, false information or someone else's personal data through our forms;",
            "pretend to be Codustry or to be affiliated with us.",
          ],
        },
        "We may limit or block access for anyone who breaks these rules.",
        `If you believe you have found a security vulnerability, please report it to ${EMAIL} and give us reasonable time to fix it before disclosing it. We appreciate responsible disclosure.`,
      ],
    },
    {
      id: "intellectual-property",
      title: "4. Intellectual property",
      body: [
        "The Website and its content, including text, graphics, images, video, code, product names, logos and the Codustry, Tonbab and REDBLU names and marks, belong to Codustry or our licensors and are protected by intellectual property laws. Client names and logos belong to their owners and are shown with permission or as factual references.",
        "You may view the Website and print or save pages for your own reference, including to evaluate working with us. You may not copy, modify, distribute, sell or republish its content for any other purpose without our written permission.",
        "Some software we publish, such as code on GitHub, is released under open-source licences. Those licences govern that code.",
      ],
    },
    {
      id: "your-submissions",
      title: "5. What you send us",
      body: [
        "When you send us information through the Website (for example a project enquiry), you confirm you have the right to share it. We will treat business information you share in an enquiry as confidential and use it only to respond and discuss working together. If you need formal confidentiality before sharing sensitive details, ask us and we will sign a non-disclosure agreement.",
        "Personal data you send us is handled as described in our Privacy Policy.",
      ],
    },
    {
      id: "third-party-links",
      title: "6. Third-party links",
      body: [
        "The Website links to sites we do not control, such as social networks and partners. We are not responsible for their content, availability or practices, and a link does not mean we endorse them.",
      ],
    },
    {
      id: "disclaimer",
      title: "7. Disclaimer",
      body: [
        'We work to keep the Website accurate and available, but it is provided "as is" and "as available". To the extent the law allows, we make no warranties about it, including that it will be uninterrupted, error-free or free of harmful components, or that its content is complete or up to date. Content on the Website is not professional, legal, financial or engineering advice for your specific situation.',
      ],
    },
    {
      id: "liability",
      title: "8. Limitation of liability",
      body: [
        "To the extent the law allows, Codustry is not liable for any indirect, incidental, special or consequential loss, or for loss of profit, revenue, data or business opportunity, arising from your use of, or inability to use, the Website, even if we were told such loss was possible.",
        "Nothing in these Terms limits or excludes liability that cannot be limited or excluded under Thai law, including liability for fraud, wilful misconduct or gross negligence (Civil and Commercial Code section 373), or for death or personal injury caused by negligence. Our liability for products and projects is governed by their own agreements.",
      ],
    },
    {
      id: "indemnity",
      title: "9. Indemnity",
      body: [
        "If you misuse the Website or break these Terms, you agree to compensate Codustry for reasonable losses and costs, including legal fees, that result from your misuse or breach.",
      ],
    },
    {
      id: "changes",
      title: "10. Changes",
      body: [
        "We may change the Website, or these Terms, at any time. The date at the top shows when the Terms last changed. If you keep using the Website after a change, the updated Terms apply. We may suspend or withdraw the Website, or any part of it, without notice.",
      ],
    },
    {
      id: "law",
      title: "11. Governing law and disputes",
      body: [
        "These Terms are governed by the laws of Thailand. If a dispute arises, we will first try to resolve it with you in good faith. If we cannot, the courts of Thailand have exclusive jurisdiction.",
      ],
    },
    {
      id: "general",
      title: "12. General",
      body: [
        "If any part of these Terms is found unenforceable, the rest stays in effect. If we do not enforce a right straight away, we have not waived it. These Terms, together with our Privacy Policy, are the whole agreement between you and us about your use of the Website.",
        "These Terms are published in English and Thai. If the two versions differ, the English version prevails to the extent permitted by law.",
      ],
    },
    {
      id: "contact",
      title: "13. Contact us",
      body: [ENTITY_EN, ADDRESS_EN, `Email: ${EMAIL}`, `Phone: ${PHONE}`],
    },
  ],
};

// ───────────────────────────── Terms (TH) ─────────────────────────────

const TERMS_TH: LegalDoc = {
  title: "ข้อกำหนดการใช้งาน",
  kicker: "กฎหมาย",
  updatedLabel: "ปรับปรุงล่าสุด",
  updated: "18 ธันวาคม 2569",
  tocLabel: "ในหน้านี้",
  seoDescription:
    "ข้อกำหนดที่ใช้บังคับเมื่อคุณใช้งาน codustry.com เว็บไซต์ของบริษัท โคดัสทรี (ประเทศไทย) จำกัด",
  intro: [
    `ข้อกำหนดการใช้งานนี้ ("ข้อกำหนด") ใช้บังคับกับการใช้งาน codustry.com และหน้าต่าง ๆ ของเว็บไซต์ ("เว็บไซต์") ซึ่งดำเนินการโดย${ENTITY_TH} ("โคดัสทรี" หรือ "เรา") การใช้เว็บไซต์ถือว่าคุณยอมรับข้อกำหนดนี้ หากไม่ยอมรับ โปรดงดใช้เว็บไซต์`,
  ],
  sections: [
    {
      id: "about",
      title: "1. เกี่ยวกับเว็บไซต์",
      body: [
        "เว็บไซต์นี้ให้ข้อมูลเกี่ยวกับโคดัสทรี ผลิตภัณฑ์ และบริการด้านวิศวกรรมของเรา และให้คุณติดต่อเราหรือสมัครงานได้ เนื้อหาเป็นข้อมูลทั่วไป ไม่ใช่คำเสนอ และไม่มีสิ่งใดบนเว็บไซต์ที่ก่อให้เกิดสัญญาซื้อขายผลิตภัณฑ์หรือบริการ",
      ],
    },
    {
      id: "products-and-services",
      title: "2. ผลิตภัณฑ์และงานสำหรับลูกค้า",
      body: [
        "ซอฟต์แวร์ผลิตภัณฑ์ของเรา (รวมถึง Tonbab ERP, REDBLU และ AutoScale) ให้บริการภายใต้ข้อกำหนดเฉพาะของแต่ละผลิตภัณฑ์ ซึ่งคุณยอมรับเมื่อสมัครหรือซื้อ ส่วนโครงการด้านวิศวกรรม AI และการเชื่อมต่อระบบ ให้บริการภายใต้ข้อตกลงเป็นลายลักษณ์อักษรแยกต่างหาก เช่น ใบเสนอราคา สัญญาบริการหลัก หรือขอบเขตงาน หากข้อกำหนดเหล่านั้นขัดกับข้อกำหนดนี้ ให้ใช้ข้อกำหนดเหล่านั้นสำหรับผลิตภัณฑ์หรือโครงการนั้น",
        "คำอธิบาย ความสามารถ ตัวเลข ภาพหน้าจอ และการสาธิตบนเว็บไซต์มีไว้เพื่อประกอบความเข้าใจ ผลลัพธ์จริงขึ้นอยู่กับแต่ละสถานที่ กระบวนการ และชุดข้อมูล และข้อมูลจำเพาะอาจเปลี่ยนแปลงได้ เดโม AI แบบโต้ตอบบนหน้าแรกเป็นการจำลองเพื่อประกอบความเข้าใจเท่านั้น ไม่ได้ใช้ข้อมูลจากกล้องจริง และไม่ได้แสดงความแม่นยำของระบบที่ติดตั้งใช้งานจริง",
      ],
    },
    {
      id: "acceptable-use",
      title: "3. การใช้งานที่ยอมรับได้",
      body: [
        "เมื่อใช้เว็บไซต์ คุณตกลงว่าจะไม่:",
        {
          ul: [
            "ฝ่าฝืนกฎหมายที่ใช้บังคับ รวมถึง พ.ร.บ. ว่าด้วยการกระทำความผิดเกี่ยวกับคอมพิวเตอร์",
            "พยายามเข้าถึงเว็บไซต์ เซิร์ฟเวอร์ หรือข้อมูลโดยไม่ได้รับอนุญาต หรือทดสอบความปลอดภัยโดยไม่ได้รับอนุญาตเป็นลายลักษณ์อักษรจากเรา",
            "รบกวนการทำงานของเว็บไซต์ เช่น ด้วยมัลแวร์ การโจมตีเพื่อให้ระบบหยุดให้บริการ หรือการส่งคำขออัตโนมัติจำนวนมากเกินควร",
            "ดึงหรือคัดลอกเนื้อหาเว็บไซต์จำนวนมาก หรือนำไปใช้ฝึกโมเดลแมชชีนเลิร์นนิงโดยไม่ได้รับอนุญาตเป็นลายลักษณ์อักษร",
            "ส่งสแปม ข้อมูลเท็จ หรือข้อมูลส่วนบุคคลของผู้อื่นผ่านแบบฟอร์มของเรา",
            "แอบอ้างเป็นโคดัสทรีหรืออ้างว่ามีความเกี่ยวข้องกับเรา",
          ],
        },
        "เราอาจจำกัดหรือระงับการเข้าถึงของผู้ที่ฝ่าฝืนข้อกำหนดเหล่านี้",
        `หากคุณพบช่องโหว่ด้านความปลอดภัย โปรดแจ้งที่ ${EMAIL} และให้เวลาเราแก้ไขตามสมควรก่อนเปิดเผย เราขอบคุณการเปิดเผยอย่างรับผิดชอบ`,
      ],
    },
    {
      id: "intellectual-property",
      title: "4. ทรัพย์สินทางปัญญา",
      body: [
        "เว็บไซต์และเนื้อหา รวมถึงข้อความ กราฟิก ภาพ วิดีโอ โค้ด ชื่อผลิตภัณฑ์ โลโก้ และชื่อและเครื่องหมาย Codustry, Tonbab และ REDBLU เป็นของโคดัสทรีหรือผู้อนุญาตให้ใช้สิทธิ และได้รับความคุ้มครองตามกฎหมายทรัพย์สินทางปัญญา ชื่อและโลโก้ของลูกค้าเป็นของเจ้าของ และแสดงโดยได้รับอนุญาตหรือเป็นการอ้างอิงข้อเท็จจริง",
        "คุณดูเว็บไซต์ และพิมพ์หรือบันทึกหน้าเว็บไว้อ้างอิงส่วนตัวได้ รวมถึงเพื่อพิจารณาการทำงานร่วมกับเรา แต่ห้ามคัดลอก ดัดแปลง แจกจ่าย ขาย หรือเผยแพร่เนื้อหาซ้ำเพื่อวัตถุประสงค์อื่นโดยไม่ได้รับอนุญาตเป็นลายลักษณ์อักษร",
        "ซอฟต์แวร์บางส่วนที่เราเผยแพร่ เช่น โค้ดบน GitHub อยู่ภายใต้สัญญาอนุญาตโอเพนซอร์ส ซึ่งใช้บังคับกับโค้ดนั้น",
      ],
    },
    {
      id: "your-submissions",
      title: "5. ข้อมูลที่คุณส่งให้เรา",
      body: [
        "เมื่อคุณส่งข้อมูลผ่านเว็บไซต์ (เช่น คำถามเกี่ยวกับโครงการ) คุณยืนยันว่ามีสิทธิเปิดเผยข้อมูลนั้น เราจะถือว่าข้อมูลทางธุรกิจที่คุณแจ้งเป็นความลับ และใช้เพื่อตอบกลับและหารือการทำงานร่วมกันเท่านั้น หากต้องการข้อตกลงรักษาความลับอย่างเป็นทางการก่อนแบ่งปันรายละเอียดสำคัญ แจ้งเราได้ เรายินดีลงนามสัญญาไม่เปิดเผยข้อมูล",
        "ข้อมูลส่วนบุคคลที่คุณส่งให้เราจะได้รับการจัดการตามนโยบายความเป็นส่วนตัวของเรา",
      ],
    },
    {
      id: "third-party-links",
      title: "6. ลิงก์ไปยังบุคคลภายนอก",
      body: [
        "เว็บไซต์มีลิงก์ไปยังเว็บไซต์ที่เราไม่ได้ควบคุม เช่น โซเชียลเน็ตเวิร์กและพันธมิตร เราไม่รับผิดชอบต่อเนื้อหา ความพร้อมใช้งาน หรือแนวปฏิบัติของเว็บไซต์เหล่านั้น และการมีลิงก์ไม่ได้หมายความว่าเรารับรองเว็บไซต์นั้น",
      ],
    },
    {
      id: "disclaimer",
      title: "7. ข้อจำกัดความรับผิดชอบ",
      body: [
        'เราพยายามดูแลให้เว็บไซต์ถูกต้องและพร้อมใช้งาน แต่เว็บไซต์ให้บริการ "ตามสภาพ" และ "ตามที่มี" เท่าที่กฎหมายอนุญาต เราไม่รับประกันใด ๆ รวมถึงไม่รับประกันว่าเว็บไซต์จะไม่หยุดชะงัก ไม่มีข้อผิดพลาด หรือปราศจากองค์ประกอบที่เป็นอันตราย หรือเนื้อหาครบถ้วนและเป็นปัจจุบัน เนื้อหาบนเว็บไซต์ไม่ใช่คำแนะนำทางวิชาชีพ กฎหมาย การเงิน หรือวิศวกรรมสำหรับกรณีเฉพาะของคุณ',
      ],
    },
    {
      id: "liability",
      title: "8. การจำกัดความรับผิด",
      body: [
        "เท่าที่กฎหมายอนุญาต โคดัสทรีไม่ต้องรับผิดต่อความเสียหายทางอ้อม ความเสียหายโดยบังเอิญ ความเสียหายพิเศษ หรือความเสียหายต่อเนื่อง หรือการสูญเสียกำไร รายได้ ข้อมูล หรือโอกาสทางธุรกิจ ที่เกิดจากการใช้หรือไม่สามารถใช้เว็บไซต์ แม้จะได้รับแจ้งถึงความเป็นไปได้ของความเสียหายนั้น",
        "ไม่มีสิ่งใดในข้อกำหนดนี้จำกัดหรือยกเว้นความรับผิดที่ไม่อาจจำกัดหรือยกเว้นได้ตามกฎหมายไทย รวมถึงความรับผิดจากการฉ้อฉล การจงใจ หรือความประมาทเลินเล่ออย่างร้ายแรง (ประมวลกฎหมายแพ่งและพาณิชย์ มาตรา 373) หรือความตายหรือความเสียหายต่อร่างกายอันเกิดจากความประมาทเลินเล่อ ความรับผิดเกี่ยวกับผลิตภัณฑ์และโครงการเป็นไปตามข้อตกลงของผลิตภัณฑ์หรือโครงการนั้น",
      ],
    },
    {
      id: "indemnity",
      title: "9. การชดใช้ค่าเสียหาย",
      body: [
        "หากคุณใช้เว็บไซต์ในทางที่ผิดหรือฝ่าฝืนข้อกำหนดนี้ คุณตกลงชดใช้ความเสียหายและค่าใช้จ่ายตามสมควรที่เกิดขึ้นแก่โคดัสทรี รวมถึงค่าทนายความ อันเป็นผลจากการใช้งานในทางที่ผิดหรือการฝ่าฝืนนั้น",
      ],
    },
    {
      id: "changes",
      title: "10. การเปลี่ยนแปลง",
      body: [
        "เราอาจเปลี่ยนแปลงเว็บไซต์หรือข้อกำหนดนี้ได้ทุกเมื่อ วันที่ด้านบนแสดงการแก้ไขครั้งล่าสุด หากคุณใช้เว็บไซต์ต่อหลังการเปลี่ยนแปลง ให้ถือว่ายอมรับข้อกำหนดฉบับปรับปรุง เราอาจระงับหรือยุติเว็บไซต์ทั้งหมดหรือบางส่วนได้โดยไม่ต้องแจ้งล่วงหน้า",
      ],
    },
    {
      id: "law",
      title: "11. กฎหมายที่ใช้บังคับและการระงับข้อพิพาท",
      body: [
        "ข้อกำหนดนี้อยู่ภายใต้กฎหมายไทย หากมีข้อพิพาท เราจะพยายามหาทางออกร่วมกับคุณโดยสุจริตก่อน หากไม่สามารถตกลงกันได้ ให้ศาลไทยมีเขตอำนาจแต่เพียงผู้เดียว",
      ],
    },
    {
      id: "general",
      title: "12. ข้อกำหนดทั่วไป",
      body: [
        "หากข้อกำหนดส่วนใดใช้บังคับไม่ได้ ส่วนที่เหลือยังคงมีผล การที่เราไม่ใช้สิทธิในทันทีไม่ถือเป็นการสละสิทธิ ข้อกำหนดนี้และนโยบายความเป็นส่วนตัวของเราเป็นข้อตกลงทั้งหมดระหว่างคุณกับเราเกี่ยวกับการใช้เว็บไซต์",
        "ข้อกำหนดนี้จัดทำเป็นภาษาอังกฤษและภาษาไทย หากสองฉบับแตกต่างกัน ให้ถือฉบับภาษาอังกฤษเป็นหลักเท่าที่กฎหมายอนุญาต",
      ],
    },
    {
      id: "contact",
      title: "13. ติดต่อเรา",
      body: [ENTITY_TH, ADDRESS_TH, `อีเมล: ${EMAIL}`, `โทร: ${PHONE}`],
    },
  ],
};

export const privacyPolicy = (locale: Locale): LegalDoc =>
  locale === "th" ? PRIVACY_TH : PRIVACY_EN;

export const termsOfService = (locale: Locale): LegalDoc =>
  locale === "th" ? TERMS_TH : TERMS_EN;
export const HAS_CODE_PRIVACY_PAGE = true;
