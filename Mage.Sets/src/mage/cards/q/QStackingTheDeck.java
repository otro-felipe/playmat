package mage.cards.q;

import mage.ApprovingObject;
import mage.MageInt;
import mage.MageObjectReference;
import mage.abilities.Ability;
import mage.abilities.common.ActivateIfConditionActivatedAbility;
import mage.abilities.common.EntersBattlefieldTriggeredAbility;
import mage.abilities.condition.common.MyTurnCondition;
import mage.abilities.costs.common.ExileFromHandCost;
import mage.abilities.effects.ContinuousEffectImpl;
import mage.abilities.effects.OneShotEffect;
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
import mage.constants.Zone;
import mage.game.Game;
import mage.players.Player;
import mage.target.common.TargetCardInHand;

import java.util.UUID;

/**
 * @author Thoughtseize
 */
public final class QStackingTheDeck extends CardImpl {

    public QStackingTheDeck(UUID ownerId, CardSetInfo setInfo) {
        super(ownerId, setInfo, new CardType[]{CardType.CREATURE}, "{2}{R}{R}");

        this.supertype.add(SuperType.LEGENDARY);
        this.subtype.add(SubType.Q);
        this.power = new MageInt(4);
        this.toughness = new MageInt(4);

        // When Q enters, shuffle your library, then exile cards from the top of your library until you exile a nonland card. That nonland card gains "Exile a card from your hand: Create a copy of this card. You may cast the copy. Activate only during your turn and only if this card is exiled."
        this.addAbility(new EntersBattlefieldTriggeredAbility(new QStackingTheDeckEffect()));
    }

    private QStackingTheDeck(final QStackingTheDeck card) {
        super(card);
    }

    @Override
    public QStackingTheDeck copy() {
        return new QStackingTheDeck(this);
    }
}

class QStackingTheDeckEffect extends OneShotEffect {

    QStackingTheDeckEffect() {
        super(Outcome.Benefit);
        staticText = "shuffle your library, then exile cards from the top of your library until you exile a nonland card. "
                + "That nonland card gains \"Exile a card from your hand: Create a copy of this card. You may cast the copy. "
                + "Activate only during your turn and only if this card is exiled.\"";
    }

    private QStackingTheDeckEffect(final QStackingTheDeckEffect effect) {
        super(effect);
    }

    @Override
    public QStackingTheDeckEffect copy() {
        return new QStackingTheDeckEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        Player controller = game.getPlayer(source.getControllerId());
        if (controller == null) {
            return false;
        }
        controller.shuffleLibrary(source, game);
        Card nonland = null;
        for (Card card : controller.getLibrary().getCards(game)) {
            controller.moveCards(card, Zone.EXILED, source, game);
            if (!card.isLand(game)) {
                nonland = card;
                break;
            }
        }
        game.processAction();
        if (nonland != null && game.getState().getZone(nonland.getId()) == Zone.EXILED) {
            game.addEffect(new QStackingTheDeckGainAbilityEffect(new MageObjectReference(nonland, game)), source);
        }
        return true;
    }
}

class QStackingTheDeckGainAbilityEffect extends ContinuousEffectImpl {

    private final MageObjectReference mor;

    QStackingTheDeckGainAbilityEffect(MageObjectReference mor) {
        super(Duration.Custom, Layer.AbilityAddingRemovingEffects_6, SubLayer.NA, Outcome.AddAbility);
        this.mor = mor;
    }

    private QStackingTheDeckGainAbilityEffect(final QStackingTheDeckGainAbilityEffect effect) {
        super(effect);
        this.mor = effect.mor;
    }

    @Override
    public QStackingTheDeckGainAbilityEffect copy() {
        return new QStackingTheDeckGainAbilityEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        Card card = mor.getCard(game);
        if (card == null || game.getState().getZone(card.getId()) != Zone.EXILED) {
            discard();
            return false;
        }
        Ability ability = new ActivateIfConditionActivatedAbility(Zone.EXILED, new QStackingTheDeckCopyEffect(),
                new ExileFromHandCost(new TargetCardInHand()), MyTurnCondition.instance);
        ability.setSourceId(card.getId());
        ability.setControllerId(card.getOwnerId());
        game.getState().addOtherAbility(card, ability);
        return true;
    }
}

class QStackingTheDeckCopyEffect extends OneShotEffect {

    QStackingTheDeckCopyEffect() {
        super(Outcome.PlayForFree);
        staticText = "create a copy of this card. You may cast the copy. <i>Activate only if this card is exiled.</i>";
    }

    private QStackingTheDeckCopyEffect(final QStackingTheDeckCopyEffect effect) {
        super(effect);
    }

    @Override
    public QStackingTheDeckCopyEffect copy() {
        return new QStackingTheDeckCopyEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        Player player = game.getPlayer(source.getControllerId());
        Card card = game.getCard(source.getSourceId());
        if (player == null || card == null) {
            return false;
        }
        Card cardCopy = game.copyCard(card, source, player.getId());
        if (!player.chooseUse(Outcome.PlayForFree, "Cast the copy of " + card.getName() + "?", source, game)) {
            return true;
        }
        game.getState().setValue("PlayFromNotOwnHandZone" + cardCopy.getId(), Boolean.TRUE);
        player.cast(player.chooseAbilityForCast(cardCopy, game, false), game, false, new ApprovingObject(source, game));
        game.getState().setValue("PlayFromNotOwnHandZone" + cardCopy.getId(), null);
        return true;
    }
}
