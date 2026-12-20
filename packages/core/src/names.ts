/**
 * Whether two names may belong to one person: the same name, the same first and last name around a
 * middle name or initial, or a common nickname of the same first name. Only ever a suggestion shown
 * to the person, never a reason to merge.
 */

/** Common English first names and their nicknames: each group is one name. */
const GROUPS: readonly string[][] = [
  ["abigail", "abby"],
  ["albert", "al", "bert"],
  ["alexander", "alex", "xander"],
  ["alexandra", "alex", "sasha"],
  ["andrew", "andy", "drew"],
  ["anthony", "tony"],
  ["benjamin", "ben", "benny"],
  ["catherine", "cathy", "cate", "kate"],
  ["charles", "charlie", "chuck"],
  ["christina", "chris", "tina"],
  ["christopher", "chris"],
  ["daniel", "dan", "danny"],
  ["david", "dave"],
  ["deborah", "deb", "debbie"],
  ["donald", "don"],
  ["douglas", "doug"],
  ["edward", "ed", "eddie", "ted"],
  ["elizabeth", "liz", "beth", "lizzie", "eliza"],
  ["frederick", "fred", "freddie"],
  ["geoffrey", "geoff", "jeff"],
  ["gregory", "greg"],
  ["harold", "hal", "harry"],
  ["henry", "hank", "harry"],
  ["jacqueline", "jackie"],
  ["james", "jim", "jimmy", "jamie"],
  ["jeffrey", "jeff"],
  ["jennifer", "jen", "jenny"],
  ["john", "jack", "johnny"],
  ["jonathan", "jon"],
  ["joseph", "joe", "joey"],
  ["joshua", "josh"],
  ["katherine", "kathy", "kate", "katie", "kat"],
  ["kenneth", "ken", "kenny"],
  ["lawrence", "larry"],
  ["madeline", "maddie"],
  ["margaret", "maggie", "meg", "peggy"],
  ["matthew", "matt"],
  ["maxim", "max"],
  ["maximilian", "max"],
  ["maximiliano", "max"],
  ["michael", "mike", "mikey"],
  ["nathan", "nate"],
  ["nathaniel", "nate", "nat"],
  ["nicholas", "nick", "nicky"],
  ["patricia", "pat", "patty", "trish"],
  ["patrick", "pat"],
  ["peter", "pete"],
  ["philip", "phil"],
  ["phillip", "phil"],
  ["raymond", "ray"],
  ["rebecca", "becca", "becky"],
  ["richard", "rich", "rick", "dick"],
  ["robert", "rob", "bob", "bobby", "robbie"],
  ["ronald", "ron"],
  ["samantha", "sam", "sammy"],
  ["samuel", "sam", "sammy"],
  ["stephen", "steve"],
  ["steven", "steve"],
  ["susan", "sue", "susie"],
  ["theodore", "ted", "teddy", "theo"],
  ["thomas", "tom", "tommy"],
  ["timothy", "tim", "timmy"],
  ["victoria", "vicky", "tori"],
  ["vincent", "vince"],
  ["walter", "walt"],
  ["william", "will", "bill", "billy", "liam"],
  ["zachary", "zach", "zack"],
];

const SAME = new Map<string, Set<string>>();
for (const group of GROUPS)
  for (const name of group) {
    const set = SAME.get(name) ?? new Set<string>();
    for (const other of group) set.add(other);
    SAME.set(name, set);
  }

const capital = (word: string) =>
  `${word[0]?.toLocaleUpperCase() ?? ""}${word.slice(1)}`;

/** Why two name keys may be one person, in words, or null when they are plainly not. */
export function nameLikeness(a: string, b: string): string | null {
  const x = a.split(" ").filter(Boolean);
  const y = b.split(" ").filter(Boolean);
  if (x.length < 2 || y.length < 2 || x.at(-1) !== y.at(-1)) return null;
  const [first, other] = [x[0] ?? "", y[0] ?? ""];
  if (a === b) return "the same name";
  if (first === other) return "the same first and last name";
  if (SAME.get(first)?.has(other))
    return `${capital(first)} and ${capital(other)} are the same first name`;
  return null;
}
