/**
 * The help content.
 *
 * Kept as data rather than as markup so it can be searched, counted and
 * tested, and so writing a new topic never means touching a layout.
 *
 * Written as questions a shopkeeper would actually ask, in the words they
 * would use — "why is my drawer short", not "cash variance reconciliation".
 * Someone opening help is stuck, not studying, so every answer leads with the
 * steps and explains afterwards.
 *
 * It is deliberately honest about what the app does NOT do. A help page that
 * only lists features leaves the reader to discover the limits at the counter,
 * which is the worst possible moment.
 */

export interface HelpTopic {
  q: string;
  /** Plain paragraphs. Kept short — this is read on a phone, standing up. */
  a: string[];
  /** Numbered steps, where there are steps to follow. */
  steps?: string[];
  /** Words a person might search that do not appear in the text. */
  keywords?: string;
}

export interface HelpSection {
  id: string;
  title: string;
  blurb: string;
  topics: HelpTopic[];
}

export const HELP: HelpSection[] = [
  {
    id: "start",
    title: "Getting started",
    blurb: "Setting up the shop for the first time.",
    topics: [
      {
        q: "How do I set up my shop?",
        a: [
          "Signing up creates your shop and makes you its owner. Nobody else can see your data — every shop is separate.",
          "Add your products before you start selling. You can add more at any time, and you do not need to add everything on the first day: start with what sells most.",
        ],
        steps: [
          "Sign up with your email and give the shop a name.",
          "Go to Products and add a product — the name, what you sell it for, and how many you have now.",
          "Repeat for your main items. Twenty is plenty to begin.",
          "Go to Sell and ring up a real sale to check it feels right.",
        ],
        keywords: "signup register new shop begin first time",
      },
      {
        q: "What is opening stock?",
        a: [
          "It is what is already on the shelf the day you start using the app. Enter it when you add a product.",
          "It is recorded separately from a purchase, because it is not money you spent this month — it is stock you already had. That keeps your spending figures honest.",
        ],
        keywords: "starting count initial quantity",
      },
      {
        q: "Do I need internet?",
        a: [
          "Only for signing in the first time and for sharing data between phones. Everything else works with no signal at all.",
          "Sales, stock, debts and cash counts are saved on the phone the moment you tap. When the phone next gets online they go up on their own — you never press send.",
        ],
        keywords: "offline no network airtime data bundle sync",
      },
      {
        q: "It says my sign-in has expired",
        a: [
          "The server has stopped recognising this phone — after a long time away, or if the browser's site data was cleared. You can keep selling; everything is saved on the phone.",
          "Type your password in the box at the top of the screen. Everything waiting is sent at once. Do not sign out and do not press \"Stop trying to send this\": signing out erases what has not been sent yet.",
        ],
        keywords: "sign in expired login stuck pending not sending no shop for current user",
      },
    ],
  },
  {
    id: "selling",
    title: "Selling",
    blurb: "The till: ringing up, taking money, and credit.",
    topics: [
      {
        q: "How do I make a sale?",
        a: ["Tap the products, then Charge, then say how you were paid."],
        steps: [
          "Tap a product tile to add one. Tap again for two.",
          "To change a quantity, use − and + in the sale list, or tap the number and type it.",
          "Tap Charge.",
          "Choose Cash, M-Pesa or On credit.",
        ],
        keywords: "sell ring up till checkout",
      },
      {
        q: "The customer is paying part now and the rest later",
        a: [
          "Choose On credit, pick the customer, and enter what they are handing over in \"Paying something now?\".",
          "The money you take goes into the drawer figure for tonight, and only the rest becomes a debt. You do not need two separate transactions.",
        ],
        keywords: "part payment deposit deni partial half",
      },
      {
        q: "I do not have the M-Pesa code",
        a: [
          "Record the sale anyway. The code is asked for, never required.",
          "Closing will show that item as \"No code\" so you know it cannot be ticked off against your Safaricom statement. The money is still counted; only the proof is missing.",
        ],
        keywords: "mpesa confirmation reference missing sms",
      },
      {
        q: "I sell in halves, or by the strip",
        a: [
          "For things sold by weight or volume, set the unit to kg or litre when you add the product — the till will then accept 2.5.",
          "For a pack you break open, add a measure on the product (for example \"Strip of 10\" out of a tin of 100) with its own price. Stock is taken from the same pool, so it can never disagree with itself.",
        ],
        keywords: "portion measure fraction split loose weight",
      },
      {
        q: "I rang up the wrong thing",
        a: [
          "Before charging: tap − until the line disappears, or the × on the line.",
          "After charging: it has to be reversed. See \"Undoing a sale\".",
        ],
        keywords: "mistake wrong error cancel remove",
      },
    ],
  },
  {
    id: "money",
    title: "Money at the end of the day",
    blurb: "Closing, and why the drawer should balance.",
    topics: [
      {
        q: "What does Closing actually tell me?",
        a: [
          "How much should be in the drawer, and how much should have come through M-Pesa. Count the cash, type it in, and the app tells you whether it agrees.",
          "This is the whole point of the app: a shortfall you can explain is a mistake, and one you cannot is something else. Counting every day is what makes the difference visible.",
        ],
        keywords: "close day balance count till reconcile",
      },
      {
        q: "Why is expected cash not the same as cash sales?",
        a: ["Because money reaches the drawer from more than sales. Expected cash is:"],
        steps: [
          "Cash sales today",
          "plus cash a debtor paid you today",
          "plus cash taken at the counter on a credit sale",
          "less any refund you handed back in cash",
          "less anything you paid out of the till, like transport",
        ],
        keywords: "variance difference short over drawer expected",
      },
      {
        q: "My drawer is short and I do not know why",
        a: [
          "Work through it in this order. Most shortfalls are one of the first three.",
        ],
        steps: [
          "Did someone take money out of the till for an expense without recording it? Record it under Expenses and the figure will agree.",
          "Was a credit sale rung up as cash by mistake? Check the day's sales on Closing.",
          "Was an M-Pesa sale rung up as cash? The money never entered the drawer.",
          "Was change given wrongly? A single small difference is noise.",
          "If the same person is short every week, that is a pattern rather than an accident.",
        ],
        keywords: "missing money theft loss short balance",
      },
      {
        q: "Credit sales are not in my cash figure",
        a: [
          "That is deliberate. Goods left the shop but no money arrived, so counting it as cash would make the drawer look short by exactly that amount — which looks like theft.",
          "Credit shows as its own figure. When the customer pays, that day's cash goes up.",
        ],
        keywords: "deni debt not counted missing sales",
      },
    ],
  },
  {
    id: "debts",
    title: "Debts",
    blurb: "Selling on credit, and getting paid.",
    topics: [
      {
        q: "How do I sell on credit?",
        a: [
          "At Charge, choose On credit and pick the customer. If they are new, type their name and add them there and then — a phone number is what lets you chase it later.",
          "You will see what they already owe before you agree, which is the moment that matters.",
        ],
        keywords: "deni credit lend book",
      },
      {
        q: "Somebody is paying off their debt",
        a: ["Debts, tap their name, then Record a payment. Say whether it came as cash or M-Pesa so the right column goes up at Closing."],
        keywords: "repay pay back settle clear",
      },
      {
        q: "How do I chase people who owe me?",
        a: [
          "Debts opens on \"Chase today\" — a short list of who actually needs something from you now, rather than everyone who owes you.",
          "Someone who broke a promise is at the top, because a broken promise is a stronger signal than age alone, and it is the moment to stop giving more credit.",
          "Tap Chase to open WhatsApp, SMS or the dialler with a message ready. You can edit it before sending. Afterwards you can record the day they promised to pay.",
        ],
        keywords: "remind follow up collect chase promise whatsapp",
      },
      {
        q: "They say they already paid",
        a: ["Open the customer and tap Send statement. It lists every purchase and payment with dates, which settles the argument without an argument."],
        keywords: "dispute statement history proof argue",
      },
      {
        q: "This debt will never be paid",
        a: [
          "The owner can write it off on the customer's page. It stays in the history — nothing is deleted — and it appears as a loss in the reports, which is what it is.",
        ],
        keywords: "write off bad debt forgive cancel",
      },
    ],
  },
  {
    id: "stock",
    title: "Stock",
    blurb: "Deliveries, counts, and things that expire.",
    topics: [
      {
        q: "A delivery has arrived",
        a: [
          "Products, then Restock. Choose the product, enter how many came and what they cost.",
          "If the product tracks batches, you will also be asked for the batch number and expiry date from the carton.",
        ],
        keywords: "delivery buy purchase receive supplier",
      },
      {
        q: "The shelf does not match the app",
        a: [
          "Products, then Adjust. Say whether it was a recount, damage, or something lost or stolen — those are different conversations and the reports keep them apart.",
          "To find out where the two drifted apart, open Reports, then Stock ledger. It shows every movement with a running balance, so you can point at the line rather than guess.",
        ],
        keywords: "count wrong mismatch missing stock take adjust damage",
      },
      {
        q: "I sell medicine and need expiry dates",
        a: [
          "Turn on \"Track batches and expiry\" on the product. Every delivery then asks for the batch number and expiry date off the carton.",
          "The till always sells the batch that expires soonest, and refuses to sell an expired one even though the count says you have it.",
          "Products then Expiry shows what is dying, soonest first. Products then Find a batch answers a recall notice: where that batch went, and who can still be contacted.",
        ],
        keywords: "medicine chemist pharmacy expiry batch recall fefo drugs",
      },
      {
        q: "Some things I do not want to count",
        a: ["Turn off Track stock on the product — for airtime, a carrier bag, anything with no meaningful count. It still sells; it just never appears in stock figures or low-stock warnings."],
        keywords: "airtime services no count untracked",
      },
    ],
  },
  {
    id: "corrections",
    title: "Fixing mistakes",
    blurb: "Undoing things, and what cannot be undone.",
    topics: [
      {
        q: "Undoing a sale",
        a: [
          "Only the owner can reverse a sale. Open Closing, find the day, show the sales, and tap Refund on the one that is wrong.",
          "You say why — rung up wrong, brought back, or brought back damaged — and the app works out the rest: stock goes back, and the money comes off the drawer figure.",
          "The original sale is never deleted. The reversal is recorded beside it with your name on it.",
        ],
        keywords: "refund reverse void cancel undo return mistake",
      },
      {
        q: "Refunding an M-Pesa sale",
        a: [
          "Give the money back in cash. The app cannot send M-Pesa, and says so rather than pretending.",
          "Closing lowers what it expects in the drawer, not in M-Pesa, because that is where the money actually went.",
        ],
        keywords: "mpesa refund send back",
      },
      {
        q: "Somebody returns goods they took on credit",
        a: ["Reverse the sale as normal. No cash changes hands — their debt simply drops, because they never paid in the first place."],
        keywords: "credit return deni refund",
      },
      {
        q: "What can I not undo?",
        a: [
          "Nothing is ever deleted in this app; mistakes are corrected by recording a correction. That is what makes the figures trustworthy weeks later.",
          "A sale is reversed, a debt is written off, an expense is voided, a stock error is adjusted. Each stays visible in the history.",
        ],
        keywords: "delete remove erase history audit",
      },
    ],
  },
  {
    id: "suppliers",
    title: "Suppliers and purchases",
    blurb: "Deliveries, invoices, and what you owe.",
    topics: [
      {
        q: "Recording a delivery from a supplier",
        a: [
          "Manage, then Record a purchase. Owner only.",
          "Choose the supplier, type the invoice number, then add each product with how many came in and what it cost. Stock goes up the moment you save, even offline.",
          "Type how much you paid on the spot. Whatever you did not pay goes on that supplier's account.",
        ],
        keywords: "purchase delivery invoice supplier wholesaler stock in buy",
      },
      {
        q: "Paying a supplier later",
        a: ["Manage, Suppliers, tap the supplier, then Record a payment. Say where the money came from: cash from the till makes tonight's drawer lighter, and Closing already expects that."],
        keywords: "pay supplier balance owe settle account",
      },
      {
        q: "How much do I owe my suppliers?",
        a: ["Reports, then Supplier balances. It shows every supplier, what you owe, and how old it is — the same way a supplier's own statement reads, oldest deliveries paid first."],
        keywords: "owe supplier balance statement ageing creditors",
      },
      {
        q: "Buying from someone with no account",
        a: ["Leave the supplier as \"No supplier\". The purchase is recorded as paid in full on the spot, so there is no balance to track."],
        keywords: "cash purchase market no supplier",
      },
      {
        q: "I recorded the wrong delivery",
        a: [
          "A saved purchase cannot be edited — its stock has already moved.",
          "If goods were invoiced but never came, record a credit note with the reason Short delivery: it takes them off the shelf count and, once the supplier agrees, off what you owe. For any other mistake in the count, use Adjust stock.",
        ],
        keywords: "wrong mistake edit delete purchase",
      },
      {
        q: "Sending goods back to a supplier",
        a: [
          "Manage, Suppliers, tap the supplier, then Return goods / credit note. Owner only.",
          "Choose why (expired, damaged, wrong item, short delivery), optionally the delivery they came on, then the items and how many. They leave the shelf the moment you save.",
          "Then say how the supplier made good: off what you owe, or money back. Money back into the till makes tonight's drawer heavier, and Closing expects that.",
        ],
        keywords: "return supplier credit note expired damaged send back refund",
      },
      {
        q: "The supplier overcharged me",
        a: ["Record a credit note with the reason Overcharged. No goods go back; only the amount the supplier agreed comes off what you owe."],
        keywords: "overcharge price wrong invoice credit note discount",
      },
    ],
  },
  {
    id: "expenses",
    title: "Expenses",
    blurb: "Rent, wages, transport — and the drawer.",
    topics: [
      {
        q: "Recording money spent",
        a: [
          "Reports, then Expenses. Owner only.",
          "Say where the money came from. This matters more than the category: cash from the till means tonight's drawer should be lighter, and Closing will expect that. Without it your count reads short and looks like theft.",
        ],
        keywords: "rent wages salary transport electricity licence spend pay out",
      },
      {
        q: "Should buying stock go in as an expense?",
        a: ["No. Record it under Manage, then Record a purchase — or as a Restock for a single item. Stock already counts against your profit when it sells, and entering it twice would understate what you actually made."],
        keywords: "stock purchase double count supplier",
      },
      {
        q: "I typed the wrong amount",
        a: ["Open Expenses and void it. It stays in the list struck through, and counts for nothing. The amount itself cannot be edited, so nobody can quietly rewrite what was spent."],
        keywords: "wrong amount edit delete void",
      },
    ],
  },
  {
    id: "reports",
    title: "Reports",
    blurb: "What each report answers.",
    topics: [
      {
        q: "Which report do I want?",
        a: ["Pick by the question you are asking:"],
        steps: [
          "Reports — how trade is going: sales, profit, best sellers, cash variance.",
          "Products — did each item earn its shelf space: sold, left, and what it made.",
          "Stock ledger — why does the count say what it says: every movement with a running balance.",
          "Profit & loss — did the shop make money: sales, less cost of goods, losses and running costs.",
          "Dispensing register — every prescription medicine handed over, and to whom.",
        ],
        keywords: "report which choose profit sales",
      },
      {
        q: "A report for a particular month, or between two dates",
        a: [
          "Every report has the same choices at the top: Today, Yesterday, Last 7 days, Last 30 days, This month, Last month. For anything else tap \"Choose dates…\" and pick a whole month, or any From and To dates (up to a year).",
          "The choice follows you into Products, Stock ledger, Profit & loss and Purchases, so they all cover the same days.",
          "The phone keeps the last two months. For older dates it fetches the records from the server — this needs internet, and the report says so while it loads. It never shows part of a period as if it were the whole.",
        ],
        keywords: "date range month custom period from to august last year older history",
      },
      {
        q: "Sales and money received are different numbers",
        a: [
          "Both are right, and they answer different questions. Sales counts goods that left the shop, including on credit. Money received counts what actually arrived, including old debts paid today.",
          "They only agree in a shop that never sells on credit.",
        ],
        keywords: "difference total received sales credit",
      },
      {
        q: "Can I print or share a report?",
        a: [
          "Every report has a Print button, and prints with your shop name, the report title and the dates at the top.",
          "Reports and Closing also have Share, which sends a plain-text summary — small enough for WhatsApp on any connection.",
        ],
        keywords: "print share whatsapp export paper letterhead",
      },
      {
        q: "Some profit figures say \"unknown\"",
        a: ["Profit needs to know what the goods cost. Cost is captured from the moment you record a buying price, and cannot be worked out backwards for sales made before that. Those lines are left out rather than counted as free."],
        keywords: "profit unknown cost missing margin",
      },
    ],
  },
  {
    id: "staff",
    title: "Staff",
    blurb: "Adding attendants, and what they can do.",
    topics: [
      {
        q: "Adding someone who works for me",
        a: [
          "Settings → Staff, then Assign a new cashier: their email, their name and a password for them. This step needs internet.",
          "They get an email asking them to confirm the address. Once they open it, they can sign in on their phone with that email and password — until then the list shows them as Waiting for email, with a button to send it again. This is so nobody else can claim the place you made for them.",
        ],
        keywords: "attendant staff employee worker add user invite cashier confirm email",
      },
      {
        q: "Changing my name, phone number, or the shop's name",
        a: [
          "Settings → Your details. Change it, then Save — or Undo changes to put it back. It needs the internet.",
          "Type the phone number any way — 0712 345 678 works — and it is saved in the international form, +254 and nine digits.",
          "Your name is on every sale and count you make. Only the owner can rename the shop; cashiers' phones show the new name the next time they sign in.",
        ],
        keywords: "name rename shop profile my details account change spelling phone number mobile +254",
      },
      {
        q: "It says the shop's account is paused",
        a: [
          "The provider of Duka Lite has put the account on hold — usually for an unpaid subscription. The screen says why, and who to call.",
          "Nothing is deleted. Every sale already on your phones is kept and sends by itself the moment the account is restored. Settings → Sync shows what is waiting.",
        ],
        keywords: "paused suspended blocked locked subscription payment account on hold",
      },
      {
        q: "Removing someone who no longer works here",
        a: [
          "Settings → Staff, then Remove next to their name. They lose access straight away, even on a phone that is still signed in. Everything they recorded stays, under their name.",
          "First let their phone send everything it has — anything still waiting on it is refused once they are removed. If they come back, add the same email again and their old account returns.",
        ],
        keywords: "remove delete fire attendant cashier staff leave access",
      },
      {
        q: "What is \"Sales to check\" on Reports?",
        a: [
          "Sales that were saved but do not add up: an item sold below its price, an item whose total is not price × quantity, or a sale whose total is not the sum of its items.",
          "The till never lets anyone type a price, so this usually means the price changed while that phone was offline — or the sale did not come from the till. The sale is always kept. Look into it, then press Mark as checked.",
        ],
        keywords: "sales to check flagged below price discount mismatch fraud suspicious",
      },
      {
        q: "The same M-Pesa code on two sales",
        a: [
          "If an M-Pesa code is typed on a sale when it was already used on another, that sale appears under Sales to check, pointing at the first one.",
          "One payment cannot pay for two sales. Sometimes it is an honest slip — the code from the wrong message. Sometimes it is how the second customer's cash goes missing. Check the M-Pesa statement for that code.",
        ],
        keywords: "mpesa code twice duplicate repeated same payment fraud",
      },
      {
        q: "Seeing who changed a price, or removed someone",
        a: [
          "Manage, then Activity log. It lists every price change, every product added or removed, every cashier invited, joined, removed or brought back — and any unsent sale a phone gave up on — with who did it and when.",
          "Nobody can edit or delete it, including you. It needs the internet to open.",
        ],
        keywords: "activity log audit history who changed price staff discarded unsent",
      },
      {
        q: "What can an attendant not do?",
        a: [
          "Reverse a sale, record an expense, write off a debt, or change prices and products. Those are money leaving with nothing coming back, which is the hardest thing to check afterwards.",
          "They can sell, take payments, receive deliveries, record damage, add customers, and chase debts.",
        ],
        keywords: "permission rights owner attendant restrict",
      },
      {
        q: "Can I tell who sold what?",
        a: [
          "Yes — Reports shows sales by attendant. Note the drawer is counted once a day rather than per person, so this shows who was selling, not who is responsible for a shortfall.",
        ],
        keywords: "who sold attendant accountability shift",
      },
    ],
  },
  {
    id: "install",
    title: "Installing the app",
    blurb: "Putting it on a phone, tablet or computer.",
    topics: [
      {
        q: "Why install it?",
        a: [
          "It opens from your home screen like any other app, fills the whole screen with no browser bar, and starts faster.",
          "It also works with no internet once installed, which is the point.",
        ],
        keywords: "install app home screen icon pwa download",
      },
      {
        q: "How do I install it?",
        a: [
          "If an Install button appears in Settings → Help & install, tap it — that is the whole process.",
          "On an iPhone or iPad, Safari does it differently: tap the Share button, then \"Add to Home Screen\".",
          "On a computer, look for an install icon at the right-hand end of the address bar in Chrome or Edge.",
        ],
        keywords: "install android iphone ipad windows laptop chrome safari edge",
      },
      {
        q: "There is no Install button",
        a: [
          "A browser only offers to install over a secure address — https, or localhost on the same machine. Opening the app by typing another computer's IP address will not offer it.",
          "Use the address the shop was given, not a numbered address on the network. Settings → Help & install will tell you which of the two is missing if it still does not appear.",
        ],
        keywords: "no install button missing cannot install https secure",
      },
    ],
  },
  {
    id: "trouble",
    title: "When something is wrong",
    blurb: "The problems that actually come up.",
    topics: [
      {
        q: "It says items are waiting to sync",
        a: [
          "That is normal with no signal. Nothing is lost — it is saved on this phone and goes up on its own when you are online.",
          "If something is stuck after you have been online a while, Settings → Sync shows what it is and why the server refused it.",
        ],
        keywords: "sync pending offline stuck waiting upload",
      },
      {
        q: "Another phone is not showing today's sales",
        a: [
          "Each phone keeps its own copy and shares it when online. A phone that has been offline all day will not have another phone's sales until both have been online.",
          "The figures are never wrong — only late.",
        ],
        keywords: "two phones different missing not showing share devices",
      },
      {
        q: "The screen looks broken or half-loaded",
        a: ["Pull down to refresh, or close and reopen the app. This usually means an update arrived while the page was open, and reloading picks it up."],
        keywords: "blank white broken stuck reload refresh update",
      },
      {
        q: "Losing a phone",
        a: [
          "Anything already synced is safe and appears on any other phone you sign in on.",
          "Anything that never got online was only on that phone. Settings → Sync can share a plain-text list of everything not yet sent — worth doing if a phone is failing.",
        ],
        keywords: "lost stolen broken phone backup recover data",
      },
    ],
  },
];

/** Every topic, flattened, for searching. */
export function searchHelp(query: string): Array<{ section: HelpSection; topic: HelpTopic }> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const words = q.split(/\s+/);
  const out: Array<{ section: HelpSection; topic: HelpTopic }> = [];

  for (const section of HELP) {
    for (const topic of section.topics) {
      // The keywords field exists so a shopkeeper's word finds a topic written
      // in different words — "deni" reaching the credit topics, for instance.
      const hay = [
        section.title,
        topic.q,
        ...topic.a,
        ...(topic.steps ?? []),
        topic.keywords ?? "",
      ]
        .join(" ")
        .toLowerCase();
      if (words.every((w) => hay.includes(w))) out.push({ section, topic });
    }
  }
  return out;
}
