package mage.cards.s;

import mage.MageObjectReference;
import mage.abilities.Ability;
import mage.abilities.common.SimpleActivatedAbility;
import mage.abilities.costs.common.SacrificeSourceCost;
import mage.abilities.costs.common.TapSourceCost;
import mage.abilities.costs.mana.GenericManaCost;
import mage.abilities.effects.ContinuousEffectImpl;
import mage.abilities.effects.OneShotEffect;
import mage.abilities.effects.common.GainLifeEffect;
import mage.cards.Card;
import mage.cards.CardImpl;
import mage.cards.CardSetInfo;
import mage.cards.Cards;
import mage.cards.CardsImpl;
import mage.constants.CardType;
import mage.constants.Duration;
import mage.constants.Layer;
import mage.constants.Outcome;
import mage.constants.SubLayer;
import mage.constants.SubType;
import mage.constants.Zone;
import mage.game.Game;
import mage.game.permanent.Permanent;
import mage.players.Player;
import mage.watchers.common.CardsPutIntoGraveyardWatcher;

import java.util.UUID;

/**
 * @author Thoughtseize
 */
public final class SupperForSpiders extends CardImpl {

    public SupperForSpiders(UUID ownerId, CardSetInfo setInfo) {
        super(ownerId, setInfo, new CardType[]{CardType.INSTANT}, "{1}{B}");

        // Put onto the battlefield under your control all creature cards in your opponents' graveyards that were put there from the battlefield this turn. They are Food artifacts with "{2}, {T}, Sacrifice this artifact: You gain 3 life." (They lose all other types and subtypes.)
        this.getSpellAbility().addEffect(new SupperForSpidersEffect());
        this.getSpellAbility().addWatcher(new CardsPutIntoGraveyardWatcher());
    }

    private SupperForSpiders(final SupperForSpiders card) {
        super(card);
    }

    @Override
    public SupperForSpiders copy() {
        return new SupperForSpiders(this);
    }
}

class SupperForSpidersEffect extends OneShotEffect {

    SupperForSpidersEffect() {
        super(Outcome.PutCardInPlay);
        staticText = "put onto the battlefield under your control all creature cards in your opponents' graveyards that "
                + "were put there from the battlefield this turn. They are Food artifacts with \"{2}, {T}, Sacrifice "
                + "this artifact: You gain 3 life.\" <i>(They lose all other types and subtypes.)</i>";
    }

    private SupperForSpidersEffect(final SupperForSpidersEffect effect) {
        super(effect);
    }

    @Override
    public SupperForSpidersEffect copy() {
        return new SupperForSpidersEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        Player controller = game.getPlayer(source.getControllerId());
        CardsPutIntoGraveyardWatcher watcher = game.getState().getWatcher(CardsPutIntoGraveyardWatcher.class);
        if (controller == null || watcher == null) {
            return false;
        }
        Cards cards = new CardsImpl();
        for (Card card : watcher.getCardsPutIntoGraveyardFromBattlefield(game)) {
            if (card.isCreature(game)
                    && game.getOpponents(controller.getId()).contains(card.getOwnerId())
                    && game.getState().getZone(card.getId()) == Zone.GRAVEYARD) {
                cards.add(card);
            }
        }
        if (cards.isEmpty()) {
            return true;
        }
        for (Card card : cards.getCards(game)) {
            game.addEffect(new SupperForSpidersFoodEffect(new MageObjectReference(card, game, 1)), source);
        }
        controller.moveCards(cards, Zone.BATTLEFIELD, source, game);
        return true;
    }
}

class SupperForSpidersFoodEffect extends ContinuousEffectImpl {

    private final MageObjectReference mor;

    SupperForSpidersFoodEffect(MageObjectReference mor) {
        super(Duration.Custom, Layer.TypeChangingEffects_4, SubLayer.NA, Outcome.Neutral);
        this.mor = mor;
    }

    private SupperForSpidersFoodEffect(final SupperForSpidersFoodEffect effect) {
        super(effect);
        this.mor = effect.mor;
    }

    @Override
    public SupperForSpidersFoodEffect copy() {
        return new SupperForSpidersFoodEffect(this);
    }

    @Override
    public boolean isInactive(Ability source, Game game) {
        Permanent permanent = mor.getPermanent(game);
        if (permanent == null && game.getState().getZoneChangeCounter(mor.getSourceId()) > mor.getZoneChangeCounter()) {
            discard();
            return true;
        }
        return false;
    }

    @Override
    public boolean hasLayer(Layer layer) {
        return layer == Layer.TypeChangingEffects_4 || layer == Layer.AbilityAddingRemovingEffects_6;
    }

    @Override
    public boolean apply(Layer layer, SubLayer sublayer, Ability source, Game game) {
        Permanent permanent = mor.getPermanent(game);
        if (permanent == null) {
            return false;
        }
        switch (layer) {
            case TypeChangingEffects_4:
                permanent.removeAllCardTypes(game);
                permanent.removeAllSubTypes(game);
                permanent.addCardType(game, CardType.ARTIFACT);
                permanent.addSubType(game, SubType.FOOD);
                break;
            case AbilityAddingRemovingEffects_6:
                Ability food = new SimpleActivatedAbility(new GainLifeEffect(3), new GenericManaCost(2));
                food.addCost(new TapSourceCost());
                food.addCost(new SacrificeSourceCost().setText("sacrifice this artifact"));
                permanent.addAbility(food, source.getSourceId(), game);
                break;
        }
        return true;
    }

    @Override
    public boolean apply(Game game, Ability source) {
        return false;
    }
}
