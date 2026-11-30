package mage.cards.t;

import mage.MageIdentifier;
import mage.MageObjectReference;
import mage.abilities.Ability;
import mage.abilities.common.SimpleStaticAbility;
import mage.abilities.effects.AsThoughEffectImpl;
import mage.cards.Card;
import mage.cards.CardImpl;
import mage.cards.CardSetInfo;
import mage.constants.AsThoughEffectType;
import mage.constants.CardType;
import mage.constants.Duration;
import mage.constants.Outcome;
import mage.constants.SuperType;
import mage.constants.Zone;
import mage.game.Game;
import mage.game.permanent.Permanent;
import mage.players.Player;
import mage.util.CardUtil;
import mage.watchers.common.OnceEachTurnCastWatcher;

import java.util.UUID;

/**
 * @author Thoughtseize
 */
public final class TheHolodeck extends CardImpl {

    public TheHolodeck(UUID ownerId, CardSetInfo setInfo) {
        super(ownerId, setInfo, new CardType[]{CardType.ARTIFACT}, "{7}");

        this.supertype.add(SuperType.LEGENDARY);

        // Once during each of your turns, you may play a permanent card you own from outside the game or from your graveyard.
        this.addAbility(
                new SimpleStaticAbility(new TheHolodeckEffect())
                        .setIdentifier(MageIdentifier.OnceEachTurnCastWatcher)
                        .addHint(OnceEachTurnCastWatcher.getHint()),
                new OnceEachTurnCastWatcher()
        );
    }

    private TheHolodeck(final TheHolodeck card) {
        super(card);
    }

    @Override
    public TheHolodeck copy() {
        return new TheHolodeck(this);
    }
}

class TheHolodeckEffect extends AsThoughEffectImpl {

    TheHolodeckEffect() {
        super(AsThoughEffectType.PLAY_FROM_NOT_OWN_HAND_ZONE, Duration.WhileOnBattlefield, Outcome.PutCardInPlay);
        staticText = "Once during each of your turns, you may play a permanent card you own from outside the game "
                + "or from your graveyard";
    }

    private TheHolodeckEffect(final TheHolodeckEffect effect) {
        super(effect);
    }

    @Override
    public TheHolodeckEffect copy() {
        return new TheHolodeckEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        return true;
    }

    @Override
    public boolean applies(UUID objectId, Ability source, UUID affectedControllerId, Game game) {
        if (!source.isControlledBy(affectedControllerId) || !game.isActivePlayer(affectedControllerId)) {
            return false;
        }
        Player controller = game.getPlayer(affectedControllerId);
        Permanent holodeck = source.getSourcePermanentIfItStillExists(game);
        OnceEachTurnCastWatcher watcher = game.getState().getWatcher(OnceEachTurnCastWatcher.class);
        if (controller == null || holodeck == null || watcher == null
                || watcher.isAbilityUsed(affectedControllerId, new MageObjectReference(holodeck, game))) {
            return false;
        }
        UUID mainCardId = CardUtil.getMainCardId(game, objectId);
        Card card = game.getCard(mainCardId);
        if (card == null || !card.isOwnedBy(affectedControllerId) || !card.isPermanent(game)) {
            return false;
        }
        return controller.getSideboard().contains(mainCardId)
                || game.getState().getZone(mainCardId) == Zone.GRAVEYARD;
    }
}
