import consultantStyles from '../companies/company-consultant.module.css';
import { PlatformConsultantProvidersPage } from './platform-consultant-providers-page';
import { PlatformConsultantSettingsPage } from './platform-consultant-settings-page';

/** Configurações → Consultor IA: configuração global + credenciais dos provedores. */
export function PlatformConsultantPage() {
  return (
    <div className={consultantStyles.page}>
      <PlatformConsultantSettingsPage />
      <PlatformConsultantProvidersPage headingLevel="h2" />
    </div>
  );
}
