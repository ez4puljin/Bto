import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity';
import { MarketingModule } from '../marketing';
import { FacebookController } from './controllers/facebook.controller';
import { FacebookWebhookController } from './controllers/facebook-webhook.controller';
import { FACEBOOK_FETCH, type FacebookFetch } from './facebook-graph.client';
import { FacebookInboxFlowService } from './services/facebook-inbox-flow.service';
import { FacebookInboxService } from './services/facebook-inbox.service';
import { FacebookPagePostsFlowService } from './services/facebook-page-posts-flow.service';
import { FacebookPostFlowService } from './services/facebook-post-flow.service';
import { FacebookSettingsFlowService } from './services/facebook-settings-flow.service';

/** The module's own way out to Meta; tests replace FACEBOOK_FETCH with a scripted fetch. */
const FETCH = {
  provide: FACEBOOK_FETCH,
  useValue: ((url, init) => fetch(url, init)) satisfies FacebookFetch,
};

const SERVICES = [
  FacebookSettingsFlowService,
  FacebookInboxService,
  FacebookInboxFlowService,
  FacebookPostFlowService,
  FacebookPagePostsFlowService,
];

/**
 * The company's Facebook Page (ADR-0276, docs/modules/facebook.md): Messenger conversations
 * answered in Bto and marketing pictures published to the Page; reads the gallery of marketing;
 * nobody imports it.
 */
@Module({
  imports: [IdentityModule, MarketingModule],
  providers: [FETCH, ...SERVICES],
  exports: SERVICES,
})
export class FacebookModule {}

@Module({
  imports: [FacebookModule],
  controllers: [FacebookController, FacebookWebhookController],
})
export class FacebookHttpModule {}
