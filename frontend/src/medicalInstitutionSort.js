const priorityInstitutions = ['彰基', '秀傳', '漢基', '部彰'];
const chineseCollator = new Intl.Collator('zh-Hant');

function getInstitutionGroup(name) {
  const [group] = name.split('-', 1);
  return group.trim();
}

function compareInstitutionNames(firstName, secondName) {
  const firstGroup = getInstitutionGroup(firstName);
  const secondGroup = getInstitutionGroup(secondName);
  const firstPriority = priorityInstitutions.indexOf(firstGroup);
  const secondPriority = priorityInstitutions.indexOf(secondGroup);

  if (firstPriority !== secondPriority) {
    if (firstPriority === -1) return 1;
    if (secondPriority === -1) return -1;
    return firstPriority - secondPriority;
  }

  if (firstPriority === -1) {
    const lengthDifference = Array.from(firstGroup).length - Array.from(secondGroup).length;
    if (lengthDifference) return lengthDifference;
  }

  const groupDifference = chineseCollator.compare(firstGroup, secondGroup);
  if (groupDifference) return groupDifference;

  const firstIsGroupName = firstName === firstGroup;
  const secondIsGroupName = secondName === secondGroup;
  if (firstIsGroupName !== secondIsGroupName) return firstIsGroupName ? -1 : 1;
  return chineseCollator.compare(firstName, secondName);
}

export function sortMedicalInstitutions(institutions) {
  return [...institutions].sort((first, second) => {
    const nameDifference = compareInstitutionNames(first.name, second.name);
    return nameDifference || Number(first.id) - Number(second.id);
  });
}
