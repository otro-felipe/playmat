package mage.cards.s;

import mage.MageInt;
import mage.abilities.Ability;
import mage.abilities.common.SimpleStaticAbility;
import mage.abilities.effects.ContinuousEffectImpl;
import mage.abilities.keyword.BeamMeUpAbility;
import mage.cards.Card;
import mage.cards.CardImpl;
import mage.cards.CardSetInfo;
import mage.constants.CardType;
import mage.constants.Duration;
import mage.constants.Layer;
import mage.constants.Outcome;
import mage.constants.SubLayer;
import mage.constants.SubType;
import mage.constants.SuperType;
import mage.filter.common.FilterControlledCreaturePermanent;
import mage.filter.predicate.Predicates;
import mage.filter.predicate.permanent.PermanentIdPredicate;
import mage.game.Game;
import mage.players.Player;

import java.util.UUID;

/**
 * @author Thoughtseize
 */
public final class ScottyMiracleWorker extends CardImpl {

    public ScottyMiracleWorker(UUID ownerId, CardSetInfo setInfo) {
        super(ownerId, setInfo, new CardType[]{CardType.CREATURE}, "{1}{U}{U}");

        this.supertype.add(SuperType.LEGENDARY);
        this.subtype.add(SubType.HUMAN);
        this.subtype.add(SubType.ARTIFICER);
        this.power = new MageInt(2);
        this.toughness = new MageInt(3);

        // During your main phase, each card in your graveyard has beam me up. The beam me up cost is equal to that spell's mana cost. Scotty can't be beamed up to cast a spell this way.
        this.addAbility(new SimpleStaticAbility(new ScottyMiracleWorkerEffect()));
    }

    private ScottyMiracleWorker(final ScottyMiracleWorker card) {
        super(card);
    }

    @Override
    public ScottyMiracleWorker copy() {
        return new ScottyMiracleWorker(this);
    }
}

class ScottyMiracleWorkerEffect extends ContinuousEffectImpl {

    ScottyMiracleWorkerEffect() {
        super(Duration.WhileOnBattlefield, Layer.AbilityAddingRemovingEffects_6, SubLayer.NA, Outcome.AddAbility);
        staticText = "during your main phase, each card in your graveyard has beam me up. The beam me up cost is equal "
                + "to that spell's mana cost. {this} can't be beamed up to cast a spell this way. <i>(Only instant and "
                + "sorcery spells can be cast this way. You may cast a card from your graveyard for its beam me up cost "
                + "if you also return another creature you control to its owner's hand. Then exile that spell.)</i>";
    }

    private ScottyMiracleWorkerEffect(final ScottyMiracleWorkerEffect effect) {
        super(effect);
    }

    @Override
    public ScottyMiracleWorkerEffect copy() {
        return new ScottyMiracleWorkerEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        Player controller = game.getPlayer(source.getControllerId());
        if (controller == null || !game.isActivePlayer(controller.getId()) || !game.getTurnPhaseType().isMain()) {
            return false;
        }
        FilterControlledCreaturePermanent filter = new FilterControlledCreaturePermanent("creature you control other than Scotty");
        filter.add(Predicates.not(new PermanentIdPredicate(source.getSourceId())));
        for (UUID cardId : controller.getGraveyard()) {
            Card card = game.getCard(cardId);
            if (card == null || !card.isInstantOrSorcery(game) || card.getManaCost().isEmpty()) {
                continue;
            }
            BeamMeUpAbility ability = new BeamMeUpAbility(card, card.getManaCost().getText(), filter);
            ability.setSourceId(cardId);
            ability.setControllerId(card.getOwnerId());
            game.getState().addOtherAbility(card, ability);
        }
        return true;
    }
}
