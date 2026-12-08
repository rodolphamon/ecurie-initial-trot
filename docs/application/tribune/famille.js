export async function familleTribune(db, host) {
  const {data, error} = await db.rpc('ei_tribune_famille');
  const line = text => {
    const p = document.createElement('p');
    p.textContent = text;
    host.append(p);
  };
  if (error || !data) {
    line('Les autorisations de participation sont indisponibles. Vous pouvez lire la Tribune.');
    return false;
  }
  function action(label, rpc, args) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    host.append(button);
    button.onclick = async () => {
      button.disabled = true;
      try {
        const result = await db.rpc(rpc, args);
        if (result.error) throw result.error;
        location.reload();
      } catch {
        line('La modification a échoué. Réessayez.');
        button.disabled = false;
      }
    };
  }
  for (const child of data.children) {
    line(child.name + (child.enabled ? ' peut participer à la Tribune.' : ' peut lire la Tribune.'));
    action((child.enabled ? 'Désactiver' : 'Activer') + ' les publications et commentaires pour ' + child.name,
      'ei_tribune_autoriser', {enfant:child.id, activer:!child.enabled});
  }
  if (data.needs_reminder) {
    line('Avant de participer, garde ton adresse, ton téléphone, ton école et ta position pour toi. Une photo peut aussi les révéler. Une personne rencontrée en ligne peut cacher son identité. Si un échange te met mal à l’aise ou si quelqu’un te propose un rendez-vous, parle à ton adulte responsable.');
    action('J’ai lu ces conseils', 'ei_tribune_rappel_lu', {});
  } else if (!data.writing) {
    line('Vous pouvez lire la Tribune. Pour activer la participation d’un enfant, son adulte responsable doit utiliser son propre compte rattaché par l’Écurie.');
  }
  return data.writing === true;
}
