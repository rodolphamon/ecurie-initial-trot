// Règles de saisie communes au formulaire et aux contrôles de publication.
export function supportsShoeing(event, galop = false) {
  return !galop && ['declare', 'partant'].includes(event.statut);
}

export function normalizeEngagement(event, galop = false) {
  const clean = {...event, statut: event.statut || 'engage'};
  if (clean.monte !== undefined) {
    clean[galop ? 'jockey' : 'driver'] = clean.monte;
    delete clean.monte;
  }
  if (['elimine', 'forfait'].includes(clean.statut)) {
    for (const key of ['monte', 'jockey', 'driver']) delete clean[key];
  }
  if (!supportsShoeing(clean, galop)) delete clean.ferrure;
  else if (typeof clean.ferrure === 'string') {
    clean.ferrure = clean.ferrure.trim().toUpperCase();
    if (!clean.ferrure) delete clean.ferrure;
  }
  return clean;
}
